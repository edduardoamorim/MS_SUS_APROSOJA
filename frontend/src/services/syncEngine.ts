import { normalizePerguntaId } from '../constants/rtrsMapping';
import { supabase, supabaseUrl, supabaseAnonKey } from '../lib/supabase';
import {
  extractEvidenceList,
  MAX_EVIDENCES_PER_CRITERION,
  MAX_UPLOAD_FILE_SIZE_BYTES,
  getFileTooLargeMessage,
  isPayloadTooLargeError,
  type EvidenceAttachment
} from '../lib/evidenceService';
import {
  db,
  getPendingJournalItems,
  markJournalItemStatus,
  removeJournalItem,
  type SyncJournalItem,
  getPendingMutations,
  getPendingFiles,
  getEligibleMutations,
  getEligibleFiles,
  getPendingCounts,
  markMutationStatus,
  markFileStatus,
  markMutationRetry,
  markFileRetry,
  markMutationDeadLetter,
  markFileDeadLetter,
  removeMutation,
  removeFile,
  rescueNotnullFailedMutations,
  rehabilitateFailedQueueForRetry,
  onOutboxChange,
  cacheReadData,
  purgeCorruptedQueue,
  purgeOrphanAndSyncedItems,
  type OutboxMutation,
  type OutboxFile
} from '../lib/offlineDb';

export type ConnectionState = 'ONLINE' | 'UNSTABLE' | 'OFFLINE' | 'SYNCING';
export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'error';
export type SyncPhase = 'idle' | 'offline' | 'syncing' | 'success' | 'partial_failure' | 'error' | 'auth_required';
export type SyncItemType = 'foto' | 'checklist' | 'pendencia' | 'geral';

export interface SyncProgressInfo {
  phase: SyncPhase;
  totalItems: number;
  completedItems: number;
  currentItemType?: SyncItemType;
  currentItemLabel?: string;
  progressPercent: number;
  lastDrainedCount?: number;
  errorMessage?: string | null;
  deadLetterCount?: number;
}

type StatusListener = (status: {
  connectionState: ConnectionState;
  isOnline: boolean;
  isSyncing: boolean;
  pendingCounts: { total: number; mutations: number; files: number; deadLetter: number };
  syncProgress: SyncProgressInfo;
  lastSyncTime: Date | null;
  error?: string | null;
}) => void;

class SyncEngine {
  private _connectionState: ConnectionState = typeof navigator !== 'undefined' && !navigator.onLine ? 'OFFLINE' : 'ONLINE';
  private _isOnline: boolean = typeof navigator !== 'undefined' ? navigator.onLine : true;
  private _isSyncing: boolean = false;
  private _syncStartTime: number = 0;
  private _lastSyncTime: Date | null = null;
  private _lastError: string | null = null;
  private _listeners: Set<StatusListener> = new Set();
  private _syncIntervalId: any = null;
  private _successTimerId: any = null;
  private _onlineDebounceTimer: any = null;
  private _offlineDebounceTimer: any = null;
  private _currentUser: any | null = null;
  private _currentSession: any | null = null;
  private _lastAccessToken: string | null = null;
  private _consecutiveNetworkErrors: number = 0;
  private _hasPendingResync: boolean = false;
  private _activeSyncPromise: Promise<{ success: boolean; drained: number; errors: number }> | null = null;
  private _progress: SyncProgressInfo = {
    phase: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'idle',
    totalItems: 0,
    completedItems: 0,
    progressPercent: 0,
    currentItemLabel: ''
  };

  constructor() {
    // Escuta alterações reativas na Outbox Queue (0ms)
    onOutboxChange(() => {
      this.notify();
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', (e) => {
        if (this._isSyncing) {
          e.preventDefault();
          e.returnValue = 'Existe uma sincronização de dados de campo em andamento. Deseja realmente sair?';
        }
      });

      // DETECÇÃO REATIVA IMEDIATA DE REDE (0ms)
      window.addEventListener('online', () => {
        console.log('[SyncEngine] Evento online detectado. Atualizando status imediatamente...');
        if (this._offlineDebounceTimer) {
          clearTimeout(this._offlineDebounceTimer);
          this._offlineDebounceTimer = null;
        }
        this._isOnline = true;
        this._connectionState = 'ONLINE';
        if (this._progress.phase === 'offline') {
          this._progress.phase = 'idle';
        }
        this.notify();

        if (this._onlineDebounceTimer) clearTimeout(this._onlineDebounceTimer);
        this._onlineDebounceTimer = setTimeout(async () => {
          this._onlineDebounceTimer = null;
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            this._connectionState = 'OFFLINE';
            this._isOnline = false;
            this._progress.phase = 'offline';
            this.notify();
            return;
          }

          const isAlive = await this.pingSupabase();
          if (isAlive) {
            this._connectionState = 'ONLINE';
            this._isOnline = true;
            this._consecutiveNetworkErrors = 0;
            this.notify();
            this.syncNow(true);
          } else {
            console.warn('[SyncEngine] Interface de rede presente, mas ping falhou fisicamente (UNSTABLE).');
            this._connectionState = 'UNSTABLE';
            this._isOnline = true;
            this.notify();
          }
        }, 1000);
      });

      window.addEventListener('offline', () => {
        console.log('[SyncEngine] Evento offline detectado. Ativando Modo Campo imediatamente (0ms).');
        if (this._onlineDebounceTimer) {
          clearTimeout(this._onlineDebounceTimer);
          this._onlineDebounceTimer = null;
        }
        if (this._offlineDebounceTimer) {
          clearTimeout(this._offlineDebounceTimer);
          this._offlineDebounceTimer = null;
        }

        this._connectionState = 'OFFLINE';
        this._isOnline = false;
        this._progress.phase = 'offline';
        this.notify();
      });

      // Checagem periódica a cada 45s
      this._syncIntervalId = setInterval(() => {
        if (this._isOnline && !this._isSyncing) {
          this.checkConnectivityAndSync();
        }
      }, 45000);
    }
  }

  public setOfflineImmediately(): void {
    this._isOnline = false;
    this._connectionState = 'OFFLINE';
    this._progress.phase = 'offline';
    this.notify();
  }

  public setOnlineImmediately(): void {
    this._isOnline = true;
    this._connectionState = 'ONLINE';
    if (this._progress.phase === 'offline') {
      this._progress.phase = 'idle';
    }
    this.notify();
  }

  public get connectionState(): ConnectionState {
    if (this._isSyncing) return 'SYNCING';
    return this._connectionState;
  }

  public get isOnline(): boolean {
    return this._isOnline;
  }

  public get isSyncing(): boolean {
    return this._isSyncing;
  }

  public get lastSyncTime(): Date | null {
    return this._lastSyncTime;
  }

  public get progress(): SyncProgressInfo {
    return this._progress;
  }

  public setAuthContext(user: any | null, session: any | null): void {
    const nextToken = session?.access_token || null;
    const tokenChanged = Boolean(nextToken && nextToken !== this._lastAccessToken);
    this._currentUser = user;
    this._currentSession = session;
    if (nextToken) {
      this._lastAccessToken = nextToken;
    } else {
      this._lastAccessToken = null;
    }
    if (tokenChanged && this._progress.phase === 'auth_required') {
      this.clearAuthError();
    }
  }

  public clearAuthError(): void {
    if (this._progress.phase === 'auth_required') {
      this._progress = {
        ...this._progress,
        phase: this._connectionState === 'OFFLINE' ? 'offline' : 'idle',
        errorMessage: null
      };
      this.notify();
    }
  }

  public isUserAuthenticated(): boolean {
    return Boolean(this._currentSession?.access_token);
  }

  private isRlsOrAuthError(err: any): boolean {
    if (!err) return false;
    const status = err.status ?? err.statusCode;
    const code = err.code ? String(err.code) : '';
    if (
      status === 401 ||
      status === 403 ||
      String(status) === '401' ||
      String(status) === '403' ||
      code === '401' ||
      code === '403' ||
      code === '42501' ||
      code === 'PGRST301'
    ) {
      return true;
    }
    const text = [err.message, err.error, err.details, err.hint]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return (
      text.includes('row-level security') ||
      text.includes('rls_guard') ||
      text.includes('jwt') ||
      text.includes('unauthorized') ||
      text.includes('permission denied') ||
      text.includes('not authenticated') ||
      text.includes('invalid claim') ||
      text.includes('token is expired') ||
      text.includes('expired token')
    );
  }

  private async uploadBlobToEvidenceStorage(
    safeBlob: Blob,
    safeMime: string,
    storagePath: string
  ): Promise<string> {
    if (safeBlob.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
      throw Object.assign(new Error(getFileTooLargeMessage(undefined, safeBlob.size)), {
        statusCode: 413,
        code: 'EntityTooLarge'
      });
    }

    const cleanPath = storagePath.replace(/^evidencias\//, '');
    let lastStorageError: any = null;

    try {
      let uploadRes = await supabase.storage
        .from('evidencias')
        .upload(cleanPath, safeBlob, {
          cacheControl: '3600',
          upsert: true,
          contentType: safeMime
        });

      if (uploadRes.error && this.isRlsOrAuthError(uploadRes.error)) {
        const { data: refData } = await supabase.auth.refreshSession();
        if (refData?.session?.access_token) {
          this._currentSession = refData.session;
          this._lastAccessToken = refData.session.access_token;
          uploadRes = await supabase.storage
            .from('evidencias')
            .upload(cleanPath, safeBlob, {
              cacheControl: '3600',
              upsert: true,
              contentType: safeMime
            });
        }
      }

      if (!uploadRes.error) {
        const { data: pubData } = supabase.storage.from('evidencias').getPublicUrl(cleanPath);
        if (pubData?.publicUrl) return pubData.publicUrl;
      } else {
        lastStorageError = uploadRes.error;
      }
    } catch (upEx: any) {
      lastStorageError = upEx;
    }

    if (isPayloadTooLargeError(lastStorageError)) {
      throw Object.assign(new Error(getFileTooLargeMessage(undefined, safeBlob.size)), {
        statusCode: 413,
        code: 'EntityTooLarge'
      });
    }

    if (this.isRlsOrAuthError(lastStorageError)) {
      throw lastStorageError;
    }

    try {
      const secRes = await supabase.storage
        .from('documentos-e-midias')
        .upload(cleanPath, safeBlob, {
          cacheControl: '3600',
          upsert: true,
          contentType: safeMime
        });
      if (!secRes.error) {
        const { data: secPub } = supabase.storage.from('documentos-e-midias').getPublicUrl(cleanPath);
        if (secPub?.publicUrl) return secPub.publicUrl;
      } else {
        lastStorageError = secRes.error;
      }
    } catch (secEx: any) {
      lastStorageError = secEx;
    }

    if (isPayloadTooLargeError(lastStorageError)) {
      throw Object.assign(new Error(getFileTooLargeMessage(undefined, safeBlob.size)), {
        statusCode: 413,
        code: 'EntityTooLarge'
      });
    }

    if (this.isRlsOrAuthError(lastStorageError)) {
      throw lastStorageError;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw lastStorageError || new Error('Dispositivo sem conexão física para upload');
    }

    const b64 = await this.blobToBase64(safeBlob);
    if (b64 && b64.startsWith('data:')) {
      return b64;
    }
    throw lastStorageError || new Error('Falha ao gerar URL do anexo');
  }

  private async removeStorageUrl(url: string): Promise<void> {
    if (!url || !url.startsWith('http')) return;
    try {
      const pubMatch = url.match(/\/storage\/v1\/object\/public\/([^/]+)\/(.+)/);
      if (pubMatch) {
        const bucket = pubMatch[1];
        const pathInBucket = decodeURIComponent(pubMatch[2].split('?')[0]);
        await supabase.storage.from(bucket).remove([pathInBucket]);
      }
    } catch {}
  }

  private async ensureParentAuditoriaExists(auditoriaId: string): Promise<boolean> {
    if (
      !auditoriaId ||
      auditoriaId.startsWith('mock-') ||
      auditoriaId.startsWith('temp-') ||
      auditoriaId.startsWith('assigned-pend-')
    ) {
      return false;
    }

    const { data: existingAud, error: checkAudErr } = await supabase
      .from('auditorias')
      .select('id')
      .eq('id', auditoriaId)
      .maybeSingle();

    if (checkAudErr && this.isRlsOrAuthError(checkAudErr)) {
      throw checkAudErr;
    }
    if (existingAud?.id) {
      return true;
    }

    const cachedAud = await db.cached_auditorias.get(auditoriaId);
    if (!cachedAud) {
      return false;
    }

    const propId = cachedAud.propriedade_id || cachedAud.propriedades?.id;
    if (!propId || propId.startsWith('mock-') || propId.startsWith('temp-')) {
      return false;
    }

    const nowIso = new Date().toISOString();

    const { data: existingProp, error: checkPropErr } = await supabase
      .from('propriedades')
      .select('id')
      .eq('id', propId)
      .maybeSingle();

    if (checkPropErr && this.isRlsOrAuthError(checkPropErr)) {
      throw checkPropErr;
    }

    if (!existingProp?.id && cachedAud.propriedades) {
      const p: any = cachedAud.propriedades;
      const propPayload: Record<string, any> = {
        id: propId,
        nome_fazenda: p.nome_fazenda || 'Fazenda',
        nome_produtor: p.nome_produtor || 'Produtor Rural',
        updated_at: nowIso
      };
      if (p.codigo_car !== undefined) propPayload.codigo_car = p.codigo_car;
      if (p.codigo_sigef !== undefined) propPayload.codigo_sigef = p.codigo_sigef;
      if (p.municipio !== undefined) propPayload.municipio = p.municipio;
      if (p.etapa !== undefined) propPayload.etapa = p.etapa;
      if (p.geom !== undefined) propPayload.geom = p.geom;

      const { error: createPropErr } = await supabase
        .from('propriedades')
        .upsert([propPayload], { onConflict: 'id' });

      if (createPropErr) {
        if (this.isRlsOrAuthError(createPropErr)) throw createPropErr;
        console.warn('[SYNC ENGINE] Aviso ao garantir propriedade pai na nuvem:', createPropErr);
      }
    }

    const { error: createAudErr } = await supabase
      .from('auditorias')
      .upsert(
        [
          {
            id: auditoriaId,
            propriedade_id: propId,
            tecnico_responsavel_id: cachedAud.tecnico_responsavel_id || this._currentUser?.id || null,
            status: cachedAud.status || 'Em Andamento',
            etapa: cachedAud.etapa || 'Prospecção',
            data_agendamento: cachedAud.data_agendamento || nowIso.split('T')[0],
            updated_at: nowIso
          }
        ],
        { onConflict: 'id' }
      );

    if (createAudErr) {
      if (this.isRlsOrAuthError(createAudErr)) throw createAudErr;
      console.warn('[SYNC ENGINE] Aviso ao garantir auditoria pai na nuvem:', createAudErr);
      return false;
    }

    return true;
  }

  public subscribe(listener: StatusListener): () => void {
    this._listeners.add(listener);
    this.notifySingle(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  public async notify() {
    const counts = await getPendingCounts();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ms:sync-status', {
        detail: { counts }
      }));
    }
    if (!this._isSyncing && this._progress.phase !== 'success' && this._progress.phase !== 'partial_failure' && this._progress.phase !== 'auth_required' && this._progress.phase !== 'error') {
      this._progress.phase = this._connectionState === 'OFFLINE' ? 'offline' : 'idle';
      this._progress.totalItems = counts.total;
    }

    this._progress.deadLetterCount = counts.deadLetter;

    const state = {
      connectionState: this.connectionState,
      isOnline: this._isOnline,
      isSyncing: this._isSyncing,
      pendingCounts: counts,
      syncProgress: { ...this._progress },
      lastSyncTime: this._lastSyncTime,
      error: this._lastError
    };
    this._listeners.forEach(fn => fn(state));
  }

  private async notifySingle(listener: StatusListener) {
    const counts = await getPendingCounts();
    listener({
      connectionState: this.connectionState,
      isOnline: this._isOnline,
      isSyncing: this._isSyncing,
      pendingCounts: counts,
      syncProgress: { ...this._progress, deadLetterCount: counts.deadLetter },
      lastSyncTime: this._lastSyncTime,
      error: this._lastError
    });
  }

  /**
   * Ping leve via AbortController de 3 segundos contra Supabase REST
   * Qualquer resposta HTTP recebida (mesmo 401, 403, 404, 500) prova que a internet física está funcionando.
   */
  public async pingSupabase(): Promise<boolean> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return false;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);

      const targetUrl = supabaseUrl || (supabase as any)?.supabaseUrl || 'http://127.0.0.1:54321';
      const targetKey = supabaseAnonKey || (supabase as any)?.supabaseKey || '';
      const pingUrl = targetUrl.replace(/\/$/, '') + '/rest/v1/';

      // HEAD request ultraleve (0 bytes body) com cache: 'no-store' para evitar falso positivo via Service Worker/Cache
      const res = await fetch(pingUrl, {
        method: 'HEAD',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          apikey: targetKey
        }
      }).catch(() => null);

      clearTimeout(timeoutId);
      if (res && (res.status > 0 || res.ok)) return true;

      // Fallback via cliente Supabase
      if (supabase) {
        try {
          const { status } = await supabase
            .from('perguntas_rtrs')
            .select('id', { count: 'exact', head: true })
            .limit(1);
          if (status && status > 0) return true;
        } catch {
          return false;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * Calcula o tempo do Backoff Exponencial para erros transitórios de rede:
   * 2^attempts * 2 segundos (ex: 2s, 4s, 8s, 16s, até teto de 30s)
   */
  private calculateBackoffSeconds(attempts: number): number {
    const exp = Math.max(0, attempts);
    return Math.min(30, Math.pow(2, exp) * 2);
  }

  /**
   * Converte um Blob em Base64 Data URL como contingência
   */
  private blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve((reader.result as string) || '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });
  }

  /**
   * Converte uma Data URL (data:image/jpeg;base64,...) em um Blob em memória (ArrayBuffer-backed)
   * Essencial para reconstruir arquivos em dispositivos móveis (iOS Safari/WebKit)
   */
  private dataUrlToBlob(dataUrl: string): Blob | null {
    try {
      if (!dataUrl || !dataUrl.startsWith('data:')) return null;
      const parts = dataUrl.split(',');
      if (parts.length < 2) return null;
      const mimeMatch = parts[0].match(/:(.*?);/);
      const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
      const bstr = atob(parts[1]);
      let n = bstr.length;
      const u8arr = new Uint8Array(n);
      while (n--) {
        u8arr[n] = bstr.charCodeAt(n);
      }
      return new Blob([u8arr.buffer], { type: mime });
    } catch (e) {
      console.warn('[SyncEngine] Falha ao converter DataURL em Blob:', e);
      return null;
    }
  }

  /**
   * Extrai um Blob 100% íntegro em memória (ArrayBuffer) a partir de item.file_blob ou item.evidencia_url
   * Blindado contra invalidação de ponteiros File no iOS Safari / WebKit IndexedDB
   */
  private async getSafeUploadBlob(rawBlob?: Blob | null, fallbackDataUrl?: string | null, defaultMime = 'image/jpeg'): Promise<{ blob: Blob; mimeType: string } | null> {
    if (rawBlob) {
      try {
        const buf = await rawBlob.arrayBuffer();
        if (buf && buf.byteLength > 0) {
          const mime = rawBlob.type && rawBlob.type !== 'text/plain' ? rawBlob.type : defaultMime;
          return { blob: new Blob([buf], { type: mime }), mimeType: mime };
        }
      } catch (err) {
        console.warn('[SyncEngine] Ponteiro de Blob nativo ilegível no IndexedDB (comum no iOS Safari). Tentando reconstrução via DataURL...', err);
      }
    }

    if (fallbackDataUrl && fallbackDataUrl.startsWith('data:')) {
      const reconstructed = this.dataUrlToBlob(fallbackDataUrl);
      if (reconstructed && reconstructed.size > 0) {
        return { blob: reconstructed, mimeType: reconstructed.type || defaultMime };
      }
    }

    return null;
  }

  /**
   * Checagem periódica e disparo automático de sincronização
   */
  public async checkConnectivityAndSync() {
    try {
      const counts = await getPendingCounts();
      if (counts.total === 0) return;

      const isAlive = await this.pingSupabase();
      if (isAlive) {
        this._connectionState = 'ONLINE';
        this._isOnline = true;
        this._consecutiveNetworkErrors = 0;
        await this.syncNow(true);
      } else {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          this._connectionState = 'OFFLINE';
          this._isOnline = false;
        } else {
          this._connectionState = 'UNSTABLE';
          this._isOnline = true;
        }
        this.notify();
      }
    } catch (e) {
      console.warn('[SyncEngine] Falha ao testar conectividade:', e);
    }
  }

  /**
   * Executa o dreno da fila de saída (Outbox Queue) com isolamento por item (Dead-Letter Queue).
   * @param forceAll se true (acionado pelo usuário em 'Tentar Novamente'), processa os itens ignorando limites de backoff
   */
  public async syncNow(forceAll = false): Promise<{ success: boolean; drained: number; errors: number }> {
    // 1. INVESTIGAÇÃO DE DEADLOCK / MUTEX TRAVADO E RE-EXECUÇÃO AUTOMÁTICA:
    // Se já houver sincronização em andamento, aguarda a Promise ativa ou destrava por watchdog (>25s)
    if (this._isSyncing && this._activeSyncPromise) {
      const elapsed = this._syncStartTime > 0 ? Date.now() - this._syncStartTime : 0;
      if (elapsed <= 25000) {
        console.log('[SyncEngine] Sincronização em andamento. Aguardando a conclusão da Promise ativa...');
        this._hasPendingResync = true;
        return await this._activeSyncPromise;
      } else {
        console.warn(`[SyncEngine] Mutex destravado por watchdog (${elapsed}ms). Forçando nova execução.`);
        this._isSyncing = false;
        this._syncStartTime = 0;
        this._activeSyncPromise = null;
      }
    }

    const executeSync = async (): Promise<{ success: boolean; drained: number; errors: number }> => {

    // Cancelar backoff ou debounce pendente em clique forçado e reabilitar itens falhos
    if (forceAll) {
      if (this._onlineDebounceTimer) {
        clearTimeout(this._onlineDebounceTimer);
        this._onlineDebounceTimer = null;
      }
      if (this._offlineDebounceTimer) {
        clearTimeout(this._offlineDebounceTimer);
        this._offlineDebounceTimer = null;
      }
      try {
        await rehabilitateFailedQueueForRetry();
      } catch (rehErr) {
        console.warn('[SyncEngine] Aviso ao reabilitar itens da fila em forceAll:', rehErr);
      }
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      console.log('[SyncEngine] Dispositivo offline. Sincronização adiada.');
      this._connectionState = 'OFFLINE';
      this._isOnline = false;
      this._progress.phase = 'offline';
      this.notify();
      return { success: false, drained: 0, errors: 0 };
    }

        // CORREÇÃO 2: Resgatar mutações da DLQ com erro de constraint NOT NULL (23502)
    try {
      await rescueNotnullFailedMutations();
      // purgeOrphanAndSyncedItems removed to prevent queue deletion
    } catch (rErr) {
      console.warn('[SyncEngine] Aviso ao resgatar mutações NOT NULL da DLQ:', rErr);
    }

    // Obter itens elegíveis (Unified Journal + legado de outbox)
    const rawJournal = await getPendingJournalItems(forceAll);

    // ETAPA 3: Deduplicação em memória por auditoria_id + pergunta_id
    // Agrupa os itens em memória por auditoria_id + pergunta_id.
    // Se houver itens residuais com a mesma chave, processa apenas o que tiver o maior updated_at e descarta os demais.
    const journalMap = new Map<string, SyncJournalItem>();
    for (const item of rawJournal) {
      if (!item.auditoria_id || !item.pergunta_id) continue;
      // Em sincronização automática em segundo plano, não entra em loop infinito com arquivos que excederam 10 MB
      if (!forceAll && item.status === 'failed' && isPayloadTooLargeError({ message: item.last_error })) {
        continue;
      }
      const key = `${item.auditoria_id}_${item.pergunta_id}`;
      if (!journalMap.has(key)) {
        journalMap.set(key, item);
      } else {
        const existing = journalMap.get(key)!;
        const timeExisting = new Date(existing.updated_at || existing.created_at || 0).getTime();
        const timeCurrent = new Date(item.updated_at || item.created_at || 0).getTime();
        if (timeCurrent > timeExisting) {
          journalMap.set(key, item);
        }
      }
    }
    const eligibleJournal = Array.from(journalMap.values());

    // Deduplicação de mutações legadas de respostas_auditoria
    const rawMutations = await getEligibleMutations(forceAll);
    const mutMap = new Map<string, OutboxMutation>();
    const duplicateMutIds: number[] = [];
    const nonAuditMutations: OutboxMutation[] = [];

    for (const m of rawMutations) {
      if (m.table === 'respostas_auditoria' && m.payload?.auditoria_id && m.payload?.pergunta_id) {
        const key = `${m.payload.auditoria_id}_${m.payload.pergunta_id}`;
        if (!mutMap.has(key)) {
          mutMap.set(key, m);
        } else {
          const existing = mutMap.get(key)!;
          const timeExisting = new Date(existing.updated_at || existing.created_at || 0).getTime();
          const timeCurrent = new Date(m.updated_at || m.created_at || 0).getTime();
          if (timeCurrent > timeExisting) {
            if (existing.id) duplicateMutIds.push(existing.id);
            mutMap.set(key, m);
          } else {
            if (m.id) duplicateMutIds.push(m.id);
          }
        }
      } else {
        nonAuditMutations.push(m);
      }
    }

    if (duplicateMutIds.length > 0) {
      try {
        await db.outbox_mutations.bulkDelete(duplicateMutIds);
        console.log(`[SyncEngine] Limpeza: ${duplicateMutIds.length} mutações duplicadas antigas descartadas.`);
      } catch (e) {}
    }

    const tablePriority: Record<string, number> = {
      perfis: 1,
      propriedades: 2,
      auditorias: 3,
      respostas_auditoria: 4,
      pendencias: 5
    };
    const parentTables = new Set(['perfis', 'propriedades', 'auditorias']);
    const parentMutations = nonAuditMutations
      .filter(m => parentTables.has(m.table))
      .sort((a, b) => {
        const prioA = tablePriority[a.table] || 99;
        const prioB = tablePriority[b.table] || 99;
        if (prioA !== prioB) return prioA - prioB;
        return (a.id || 0) - (b.id || 0);
      });
    const childMutations = [
      ...Array.from(mutMap.values()),
      ...nonAuditMutations.filter(m => !parentTables.has(m.table))
    ].sort((a, b) => {
      const prioA = tablePriority[a.table] || 99;
      const prioB = tablePriority[b.table] || 99;
      if (prioA !== prioB) return prioA - prioB;
      return (a.id || 0) - (b.id || 0);
    });

    const eligibleMutations = [...parentMutations, ...childMutations];
    const eligibleFiles = await getEligibleFiles(forceAll);
    const totalItems = eligibleJournal.length + eligibleFiles.length + eligibleMutations.length;

    console.log('[SYNC] Iniciando processamento linear da fila...', {
      eligibleJournal: eligibleJournal.length,
      eligibleFiles: eligibleFiles.length,
      eligibleMutations: eligibleMutations.length,
      totalItems,
      forceAll,
      isOnline: this._isOnline
    });

    if (totalItems === 0) {
      this._isSyncing = false;
      this._syncStartTime = 0;
      const counts = await getPendingCounts();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ms:sync-complete', {
          detail: { drainedCount: 0, errorCount: 0, counts }
        }));
      }
      this._progress = {
        phase: this._connectionState === 'OFFLINE' ? 'offline' : 'idle',
        totalItems: 0,
        completedItems: 0,
        progressPercent: 0,
        deadLetterCount: counts.deadLetter
      };
      this.notify();
      return { success: true, drained: 0, errors: 0 };
    }

    this._isSyncing = true;
    this._syncStartTime = Date.now();

    // PASSO A: Validação Prévia de Sessão Auth (Exige JWT real do Supabase para cumprir RLS)
    try {
      let session = this._currentSession?.access_token ? this._currentSession : null;

      if (!session?.access_token) {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          if (sessionData?.session?.access_token) {
            session = sessionData.session;
            this._currentSession = session;
            this._lastAccessToken = session.access_token;
          }
        } catch (sErr) {
          console.warn('[SyncEngine] Aviso ao consultar getSession:', sErr);
        }
      }

      if (!session?.access_token) {
        try {
          const { data: refData, error: refErr } = await supabase.auth.refreshSession();
          if (!refErr && refData?.session?.access_token) {
            session = refData.session;
            this._currentSession = session;
            this._lastAccessToken = session.access_token;
          }
        } catch (rErr) {
          console.warn('[SyncEngine] Falha ao tentar refresh silencioso:', rErr);
        }
      }

      if (!session?.access_token) {
        console.warn('[SyncEngine] Nenhuma sessão Supabase com JWT válido detectada. Pausando envio sem alterar itens da fila.');
        this._isSyncing = false;
        this._syncStartTime = 0;
        this._progress = {
          phase: 'auth_required',
          totalItems,
          completedItems: 0,
          progressPercent: 0,
          errorMessage: 'Faça login novamente para transmitir os dados de campo salvos no aparelho.'
        };
        this.notify();
        return { success: false, drained: 0, errors: 0 };
      } else {
        // Se faltando menos de 5 minutos para expirar o JWT, renova preventivamente
        const expiresAt = session.expires_at || 0;
        const nowSeconds = Math.floor(Date.now() / 1000);
        if (expiresAt - nowSeconds < 300) {
          const { data: refData } = await supabase.auth.refreshSession().catch((e: any) => {
            console.warn('[SyncEngine] Erro ao renovar token preventivamente:', e);
            return { data: null };
          });
          if (refData?.session?.access_token) {
            this._currentSession = refData.session;
            this._lastAccessToken = refData.session.access_token;
          }
        }
      }
    } catch (authErr) {
      console.warn('[SyncEngine] Aviso na validação de sessão:', authErr);
    }

    this._lastError = null;
    if (this._successTimerId) {
      clearTimeout(this._successTimerId);
      this._successTimerId = null;
    }

    // PROGRESSO AUTÊNTICO: inicia em 0% (sem o falso 5%)
    this._progress = {
      phase: 'syncing',
      totalItems,
      completedItems: 0,
      progressPercent: 0,
      currentItemType: eligibleFiles.length > 0 ? 'foto' : 'checklist',
      currentItemLabel: eligibleFiles.length > 0 ? 'Conectando para envio de evidências...' : 'Iniciando envio de dados...'
    };
    this.notify();

    let drainedCount = 0;
    let errorCount = 0;
    let hadPhysicalNetworkFailure = false;
    let hadAuthFailure = false;

    const processMutationsList = async (mutationsList: OutboxMutation[], fileUrlMap: Map<string, string>) => {
      for (let j = 0; j < mutationsList.length; j++) {
        if (hadAuthFailure || hadPhysicalNetworkFailure) break;
        const mutation = mutationsList[j];
        if (!mutation.id) continue;

        const currentPercent = Math.round((drainedCount / totalItems) * 100);
        this._progress = {
          phase: 'syncing',
          totalItems,
          completedItems: drainedCount,
          progressPercent: currentPercent,
          currentItemType: 'checklist',
          currentItemLabel: `Sincronizando ${mutation.table} (${drainedCount + 1} de ${totalItems})...`
        };
        this.notify();

        console.groupCollapsed(`[SYNC ENGINE] Mutação #${mutation.id} (${mutation.table} - ${mutation.action})`);
        console.log('Payload original:', mutation.payload);

        try {
          if (!mutation.payload || typeof mutation.payload !== 'object' || Object.keys(mutation.payload).length === 0) {
            console.error('[SYNC ENGINE] Payload vazio ou corrompido. Isolando na DLQ.');
            await markMutationDeadLetter(mutation.id, 'Payload nulo ou vazio no IndexedDB', 'EMPTY_PAYLOAD');
            errorCount++;
            console.groupEnd();
            continue;
          }

          await markMutationStatus(mutation.id, 'syncing');

          const payload = { ...mutation.payload };
          if (payload.evidencia_url !== null && mutation.file_ids && mutation.file_ids.length > 0) {
            for (const fid of mutation.file_ids) {
              if (fileUrlMap.has(fid)) {
                payload.evidencia_url = fileUrlMap.get(fid);
              } else {
                const savedFile = await db.outbox_files.get(fid);
                if (savedFile?.public_url) {
                  payload.evidencia_url = savedFile.public_url;
                }
              }
            }
            payload.updated_at = payload.updated_at || new Date().toISOString();
          }

          if (mutation.table === 'pendencias') {
            if ('auditoria_id' in payload) {
              delete payload.auditoria_id;
            }
          }

          if (mutation.table === 'auditorias') {
            if ('propriedades' in payload) {
              delete payload.propriedades;
            }
          }

          if (mutation.table === 'respostas_auditoria') {
            if (payload.pergunta_id) {
              payload.pergunta_id = normalizePerguntaId(payload.pergunta_id);
            }
            if (payload.conforme === null || payload.conforme === undefined) {
              payload.conforme = false;
            }
            if (payload.nao_se_aplica !== undefined) {
              payload.nao_se_aplica = !!payload.nao_se_aplica;
            }

            if (payload.auditoria_id && (payload.auditoria_id.startsWith('mock-') || payload.auditoria_id.startsWith('assigned-pend-') || payload.auditoria_id.startsWith('temp-'))) {
              try {
                const cachedAud = await db.cached_auditorias.get(payload.auditoria_id);
                const targetPropId = cachedAud?.propriedade_id;
                if (targetPropId && !targetPropId.startsWith('mock-')) {
                  const { data: realAudit } = await supabase
                    .from('auditorias')
                    .select('id')
                    .eq('propriedade_id', targetPropId)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();
                  if (realAudit?.id) {
                    payload.auditoria_id = realAudit.id;
                    await db.outbox_mutations.update(mutation.id, { payload });
                  }
                }
              } catch (reconErr) {
                console.warn('[SYNC ENGINE] Aviso ao tentar reconciliar auditoria sintética:', reconErr);
              }
            }
          }

          const executeMutationRequest = async (): Promise<any> => {
            if (mutation.action === 'upsert') {
              const opts = mutation.on_conflict ? { onConflict: mutation.on_conflict } : undefined;
              const { error } = await supabase.from(mutation.table).upsert(payload, opts);
              return error;
            } else if (mutation.action === 'insert') {
              if ((mutation.table === 'propriedades' || mutation.table === 'auditorias') && payload.id) {
                const { error } = await supabase.from(mutation.table).upsert(payload, { onConflict: 'id' });
                return error;
              }
              const { error } = await supabase.from(mutation.table).insert(payload);
              return error;
            } else if (mutation.action === 'update') {
              let query = supabase.from(mutation.table).update(payload);
              if (mutation.match_key) {
                Object.entries(mutation.match_key).forEach(([k, v]) => {
                  query = query.eq(k, v);
                });
              } else if (payload.id) {
                query = query.eq('id', payload.id);
              }
              const { error } = await query;
              return error;
            } else if (mutation.action === 'delete') {
              let query = supabase.from(mutation.table).delete();
              if (mutation.match_key) {
                Object.entries(mutation.match_key).forEach(([k, v]) => {
                  query = query.eq(k, v);
                });
              } else if (payload.id) {
                query = query.eq('id', payload.id);
              }
              const { error } = await query;
              return error;
            }
            return null;
          };

          let responseError: any = await executeMutationRequest();

          if (responseError && this.isRlsOrAuthError(responseError)) {
            console.warn('[SYNC ENGINE] Erro de autenticação/RLS na mutação. Tentando refreshSession()...');
            try {
              const { data: refData, error: refErr } = await supabase.auth.refreshSession();
              if (!refErr && refData?.session?.access_token) {
                this._currentSession = refData.session;
                this._lastAccessToken = refData.session.access_token;
                responseError = await executeMutationRequest();
              }
            } catch (e) {
              console.warn('[SYNC ENGINE] Falha no refresh durante mutação:', e);
            }
          }

          if (responseError && this.isRlsOrAuthError(responseError)) {
            console.warn('[SYNC ENGINE] Bloqueio de autenticação/RLS persistente na mutação. Preservando como pending para novo login.');
            await markMutationStatus(mutation.id, 'pending');
            hadAuthFailure = true;
            console.groupEnd();
            break;
          }

          if (
            responseError &&
            mutation.table === 'respostas_auditoria' &&
            payload.auditoria_id &&
            (responseError.code === '23503' || responseError.message?.includes('auditoria_id') || responseError.details?.includes('auditorias'))
          ) {
            try {
              const ensured = await this.ensureParentAuditoriaExists(payload.auditoria_id);
              if (ensured) {
                responseError = await executeMutationRequest();
              }
            } catch (fkErr: any) {
              if (this.isRlsOrAuthError(fkErr)) {
                await markMutationStatus(mutation.id, 'pending');
                hadAuthFailure = true;
                console.groupEnd();
                break;
              }
            }
          }

          if (responseError && this.isRlsOrAuthError(responseError)) {
            await markMutationStatus(mutation.id, 'pending');
            hadAuthFailure = true;
            console.groupEnd();
            break;
          }

          if (!responseError) {
            await removeMutation(mutation.id);

            if (mutation.file_ids && mutation.file_ids.length > 0) {
              for (const fid of mutation.file_ids) {
                await removeFile(fid);
              }
            }

            if (mutation.table === 'respostas_auditoria' && payload.auditoria_id && payload.pergunta_id) {
              try {
                const cached = await db.cached_respostas.get([payload.auditoria_id, payload.pergunta_id]);
                if (cached) {
                  await db.cached_respostas.put({
                    ...cached,
                    evidencia_url: payload.evidencia_url,
                    updated_at: payload.updated_at || new Date().toISOString(),
                    evidencia_uploaded_at: payload.evidencia_url ? (cached.evidencia_uploaded_at || payload.updated_at || new Date().toISOString()) : null,
                    data_envio: payload.evidencia_url ? (cached.data_envio || payload.updated_at || new Date().toISOString()) : null
                  });
                }
              } catch {}
            }

            drainedCount++;
            await this.notify();
            this._consecutiveNetworkErrors = 0;
            console.groupEnd();
            continue;
          }

          const isPhysicalNetworkError =
            responseError.message?.includes('Failed to fetch') ||
            responseError.message?.includes('NetworkError') ||
            responseError.message?.includes('network connection lost') ||
            responseError.code === 'PGRST000';

          if (isPhysicalNetworkError) {
            hadPhysicalNetworkFailure = true;
            this._consecutiveNetworkErrors++;
            const nextAttempts = (mutation.attempts || 0) + 1;
            const backoffSec = this.calculateBackoffSeconds(nextAttempts);
            const nextRetry = new Date(Date.now() + backoffSec * 1000).toISOString();
            await markMutationRetry(mutation.id, nextAttempts, nextRetry, 'network_timeout', responseError.message || 'Conexão física interrompida');
            errorCount++;
            console.groupEnd();
            break;
          } else {
            console.warn('[SYNC ENGINE] Erro permanente de validação/schema na mutação. Movendo para Dead-Letter Queue:', responseError);
            await markMutationDeadLetter(mutation.id, responseError.message || JSON.stringify(responseError), responseError.code);
            errorCount++;
            console.groupEnd();
            continue;
          }
        } catch (mErr: any) {
          if (this.isRlsOrAuthError(mErr)) {
            await markMutationStatus(mutation.id, 'pending');
            hadAuthFailure = true;
            console.groupEnd();
            break;
          }
          const isPhysicalNet =
            mErr.name === 'AbortError' ||
            mErr.message?.includes('Failed to fetch') ||
            mErr.message?.includes('NetworkError') ||
            !navigator.onLine;

          if (isPhysicalNet) {
            hadPhysicalNetworkFailure = true;
            this._consecutiveNetworkErrors++;
            const nextAttempts = (mutation.attempts || 0) + 1;
            const backoffSec = this.calculateBackoffSeconds(nextAttempts);
            const nextRetry = new Date(Date.now() + backoffSec * 1000).toISOString();
            await markMutationRetry(mutation.id, nextAttempts, nextRetry, 'network_timeout', mErr.message);
            errorCount++;
            console.groupEnd();
            break;
          } else {
            await markMutationDeadLetter(mutation.id, mErr.message || 'Erro inesperado na execução', 'EXCEPTION');
            errorCount++;
            console.groupEnd();
            continue;
          }
        }
      }
    };

    try {
      // =========================================================================
      // FASE 0: ENTIDADES PAI PRIMEIRO (perfis -> propriedades -> auditorias)
      // Garante que fazendas e vistorias criadas offline existam antes das respostas!
      // =========================================================================
      if (parentMutations.length > 0 && (typeof navigator === 'undefined' || navigator.onLine)) {
        await processMutationsList(parentMutations, new Map());
      }

      // =========================================================================
      // ETAPA 2A: FAST BATCH UPSERT PARA RESPOSTAS DE TEXTO / SEM MÍDIA
      // Agrupa e transmite todas as respostas sem foto em um único HTTP POST para o Supabase
      // =========================================================================
      const textJournalItems: SyncJournalItem[] = [];
      const mediaJournalItems: SyncJournalItem[] = [];

      for (const item of eligibleJournal) {
        const isExplicitDel = item.is_explicit_delete === true || item.evidencia_url === null;
        const hasPendingMulti = Boolean(item.pending_attachments && item.pending_attachments.length > 0);
        const hasRemovedUrls = Boolean(item.removed_urls && item.removed_urls.length > 0);
        const hasMedia =
          hasPendingMulti ||
          hasRemovedUrls ||
          Boolean(item.file_blob) ||
          Boolean(item.evidencia_url && item.evidencia_url.startsWith('data:')) ||
          isExplicitDel;
        if (!hasMedia) {
          textJournalItems.push(item);
        } else {
          mediaJournalItems.push(item);
        }
      }

      if (!hadAuthFailure && !hadPhysicalNetworkFailure && textJournalItems.length > 0 && (typeof navigator === 'undefined' || navigator.onLine)) {
        console.log(`[SYNC ENGINE] Otimização: Enviando ${textJournalItems.length} respostas textuais em lote atômico...`);
        const groups = new Map<string, SyncJournalItem[]>();
        for (const item of textJournalItems) {
          const list = groups.get(item.auditoria_id) || [];
          list.push(item);
          groups.set(item.auditoria_id, list);
        }

        for (const [audId, items] of groups.entries()) {
          if (hadAuthFailure || hadPhysicalNetworkFailure) break;
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            hadPhysicalNetworkFailure = true;
            break;
          }

          let targetAudId = audId;
          if (targetAudId && (targetAudId.startsWith('mock-') || targetAudId.startsWith('assigned-pend-') || targetAudId.startsWith('temp-'))) {
            try {
              const cachedAud = await db.cached_auditorias.get(targetAudId);
              const targetPropId = cachedAud?.propriedade_id;
              if (targetPropId && !targetPropId.startsWith('mock-')) {
                const { data: realAudit } = await supabase
                  .from('auditorias')
                  .select('id')
                  .eq('propriedade_id', targetPropId)
                  .order('created_at', { ascending: false })
                  .limit(1)
                  .maybeSingle();

                if (realAudit?.id) {
                  targetAudId = realAudit.id;
                }
              }
            } catch (rErr) {
              console.warn('[SYNC ENGINE] Reconciliação em lote:', rErr);
            }
          }

          try {
            await this.ensureParentAuditoriaExists(targetAudId);
          } catch (fkEnsureErr: any) {
            if (this.isRlsOrAuthError(fkEnsureErr)) {
              hadAuthFailure = true;
              break;
            }
          }

          const nowIso = new Date().toISOString();
          const existingCachedList = await db.cached_respostas.where('auditoria_id').equals(targetAudId).toArray();
          const existingCachedMap = new Map(existingCachedList.map(c => [normalizePerguntaId(c.pergunta_id), c]));

          const batchWithUrl: any[] = [];
          const batchWithoutUrl: any[] = [];
          const cacheUpdates: any[] = [];

          for (const item of items) {
            const canonicalId = normalizePerguntaId(item.pergunta_id);
            const existingCached = existingCachedMap.get(canonicalId);
            const rawUrl =
              item.evidencia_url && !item.evidencia_url.startsWith('blob:') && !item.evidencia_url.startsWith('data:')
                ? item.evidencia_url
                : existingCached?.evidencia_url && !existingCached.evidencia_url.startsWith('blob:') && !existingCached.evidencia_url.startsWith('data:')
                ? existingCached.evidencia_url
                : null;

            const basePayload = {
              auditoria_id: targetAudId,
              pergunta_id: canonicalId,
              conforme: item.conforme ?? false,
              nao_se_aplica: item.nao_se_aplica ?? false,
              observacoes: item.observacoes || '',
              updated_at: nowIso
            };

            if (rawUrl) {
              batchWithUrl.push({ ...basePayload, evidencia_url: rawUrl });
            } else {
              batchWithoutUrl.push(basePayload);
            }

            cacheUpdates.push({
              ...basePayload,
              evidencia_url: rawUrl ?? existingCached?.evidencia_url ?? null,
              evidencia_uploaded_at: (rawUrl ?? existingCached?.evidencia_url) ? (existingCached?.evidencia_uploaded_at || existingCached?.data_envio || nowIso) : null,
              data_envio: (rawUrl ?? existingCached?.evidencia_url) ? (existingCached?.data_envio || existingCached?.evidencia_uploaded_at || nowIso) : null
            });
          }

          const runSubBatch = async (rows: any[]): Promise<any> => {
            if (rows.length === 0) return null;
            let { error } = await supabase
              .from('respostas_auditoria')
              .upsert(rows, { onConflict: 'auditoria_id,pergunta_id' });

            if (error && this.isRlsOrAuthError(error)) {
              const { data: refData, error: refErr } = await supabase.auth.refreshSession();
              if (!refErr && refData?.session?.access_token) {
                this._currentSession = refData.session;
                this._lastAccessToken = refData.session.access_token;
                const retry = await supabase
                  .from('respostas_auditoria')
                  .upsert(rows, { onConflict: 'auditoria_id,pergunta_id' });
                error = retry.error;
              }
            }
            return error;
          };

          try {
            let batchErr = await runSubBatch(batchWithUrl);
            if (!batchErr) {
              batchErr = await runSubBatch(batchWithoutUrl);
            }

            if (batchErr && this.isRlsOrAuthError(batchErr)) {
              console.warn('[SYNC ENGINE] Erro de autenticação/RLS no lote. Pausando envio sem perder itens.');
              hadAuthFailure = true;
              break;
            }

            if (!batchErr) {
              await db.cached_respostas.bulkPut(cacheUpdates);

              const journalIdsToDelete = items.map(i => i.id).filter(Boolean) as number[];
              if (journalIdsToDelete.length > 0) {
                await db.sync_journal.bulkDelete(journalIdsToDelete);
              }
              for (const it of items) {
                await removeJournalItem(it.auditoria_id, it.pergunta_id);
              }

              drainedCount += items.length;
              console.log(`[SYNC ENGINE] Fast Batch Upsert concluído com sucesso: ${items.length} itens gravados.`);
            } else {
              console.warn('[SYNC ENGINE] Fast Batch Upsert falhou com erro de validação. Processando individualmente:', batchErr.message);
              mediaJournalItems.push(...items);
            }
          } catch (batchEx: any) {
            if (this.isRlsOrAuthError(batchEx)) {
              hadAuthFailure = true;
              break;
            }
            const isNet = !navigator.onLine || batchEx.name === 'AbortError' || batchEx.message?.includes('Failed to fetch');
            if (isNet) {
              hadPhysicalNetworkFailure = true;
              break;
            } else {
              console.warn('[SYNC ENGINE] Exceção em lote, recaindo para individual:', batchEx);
              mediaJournalItems.push(...items);
            }
          }
        }
      }

      // =========================================================================
      // ETAPA 2B: PROCESSAMENTO INDIVIDUAL DE ITENS COM MÍDIA / FOTOS (Storage Upload)
      // Processa item a item do journal unificado atomicamente:
      // Passo A: Upload Storage (se houver file_blob)
      // Passo B: Upsert Postgres (respostas_auditoria) com conforme sanitizado
      // Passo C: Atualização do Cache Local (db.cached_respostas)
      // Passo D: Deleção Segura do Journal (após status 200/201 do Postgres)
      // =========================================================================
      for (let j = 0; j < mediaJournalItems.length; j++) {
        if (hadAuthFailure || hadPhysicalNetworkFailure) break;
        const item = mediaJournalItems[j];
        if (!item.auditoria_id || !item.pergunta_id) continue;

        const canonicalPerguntaId = normalizePerguntaId(item.pergunta_id);

        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          console.log('[SyncEngine] Desconexão física durante o envio do journal. Parando ciclo.');
          hadPhysicalNetworkFailure = true;
          break;
        }

        const currentPercent = Math.round((drainedCount / totalItems) * 100);
        this._progress = {
          phase: 'syncing',
          totalItems,
          completedItems: drainedCount,
          progressPercent: currentPercent,
          currentItemType: item.file_blob ? 'foto' : 'checklist',
          currentItemLabel: `Transmitindo (${drainedCount + 1} de ${totalItems}): Critério ${item.numero_criterio || canonicalPerguntaId}`
        };
        this.notify();

        console.groupCollapsed(`[SYNC ENGINE] Journal Item (${item.auditoria_id} / ${canonicalPerguntaId})`);
        await markJournalItemStatus(item.auditoria_id, item.pergunta_id, 'syncing');

        try {
          let publicUrl: string | null = item.evidencia_url || null;
          const isExplicitDelete = item.is_explicit_delete === true || item.evidencia_url === null;
          const uploadedMultiAttachments: EvidenceAttachment[] = [];
          const previewToRemoteUrl = new Map<string, string>();
          const nowUploadIso = new Date().toISOString();

          // PASSO A.0 (Multi-Anexos): Upload de pending_attachments se houver
          if (!isExplicitDelete && item.pending_attachments && item.pending_attachments.length > 0) {
            for (const pa of item.pending_attachments) {
              const safePayload = await this.getSafeUploadBlob(
                pa.file_blob,
                pa.preview_url,
                pa.mime_type || 'image/jpeg'
              );
              if (!safePayload || safePayload.blob.size === 0) continue;
              const uploadedUrl = await this.uploadBlobToEvidenceStorage(
                safePayload.blob,
                safePayload.mimeType,
                pa.storage_path || `evidencia_${item.auditoria_id}_${canonicalPerguntaId}_${pa.created_at || Date.now()}.jpg`
              );
              if (pa.preview_url) {
                previewToRemoteUrl.set(pa.preview_url, uploadedUrl);
              }
              uploadedMultiAttachments.push({
                url: uploadedUrl,
                uploaded_at: nowUploadIso,
                nome: pa.file_name,
                mime_type: safePayload.mimeType
              });
            }
            if (uploadedMultiAttachments.length > 0 && (!publicUrl || publicUrl.startsWith('blob:') || publicUrl.startsWith('data:'))) {
              publicUrl = uploadedMultiAttachments[0].url;
            }
          }

          // Remoção seletiva de anexos excluídos (removed_urls)
          if (item.removed_urls && item.removed_urls.length > 0) {
            for (const remUrl of item.removed_urls) {
              await this.removeStorageUrl(remUrl);
            }
          }

          // PASSO A (Upload Storage Blindado legado): Reconstrói o Blob em memória (iOS Safari safe) e tenta buckets 'evidencias' -> 'documentos-e-midias' -> fallback DataURL
          if (!isExplicitDelete && (!item.pending_attachments || item.pending_attachments.length === 0) && (item.file_blob || (item.evidencia_url && item.evidencia_url.startsWith('data:')))) {
            const safePayload = await this.getSafeUploadBlob(
              item.file_blob,
              item.evidencia_url,
              item.mime_type || 'image/jpeg'
            );

            if (!safePayload || safePayload.blob.size === 0) {
              console.warn(`[SYNC ENGINE] Blob indisponível para ${item.auditoria_id}/${canonicalPerguntaId}. Usando evidencia_url existente se válida.`);
            } else if (safePayload.blob.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
              throw Object.assign(new Error(getFileTooLargeMessage(item.file_name, safePayload.blob.size)), {
                statusCode: 413,
                code: 'EntityTooLarge'
              });
            } else {
              const { blob: safeBlob, mimeType: safeMime } = safePayload;
              const rawExt = safeMime === 'application/pdf'
                ? 'pdf'
                : safeMime === 'image/png'
                ? 'png'
                : safeMime === 'image/webp'
                ? 'webp'
                : ((item.file_name?.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg');
              const cleanExt = rawExt === 'jpeg' || rawExt === 'heic' || rawExt === 'heif' ? 'jpg' : rawExt;
              const rawPath = item.storage_path || `evidencia_${item.auditoria_id}_${canonicalPerguntaId}_${item.created_at || Date.now()}.${cleanExt}`;
              const storagePath = rawPath.replace(/^evidencias\//, '');

              let uploadedSuccessfully = false;
              let lastStorageError: any = null;

              // 1. Tenta bucket principal 'evidencias'
              console.log('[SYNC ENGINE] Passo A: Upload do Blob ao Storage bucket evidencias:', storagePath, `(${safeBlob.size} bytes, ${safeMime})`);
              try {
                let uploadRes = await supabase.storage
                  .from('evidencias')
                  .upload(storagePath, safeBlob, {
                    cacheControl: '3600',
                    upsert: true,
                    contentType: safeMime
                  });

                if (uploadRes.error && this.isRlsOrAuthError(uploadRes.error)) {
                  console.log('[SYNC ENGINE] Token expirado/RLS no upload do journal. Tentando refresh silencioso...');
                  const { data: refData } = await supabase.auth.refreshSession();
                  if (refData?.session?.access_token) {
                    this._currentSession = refData.session;
                    this._lastAccessToken = refData.session.access_token;
                    uploadRes = await supabase.storage
                      .from('evidencias')
                      .upload(storagePath, safeBlob, {
                        cacheControl: '3600',
                        upsert: true,
                        contentType: safeMime
                      });
                  }
                }

                if (!uploadRes.error) {
                  const { data: pubData } = supabase.storage.from('evidencias').getPublicUrl(storagePath);
                  if (pubData?.publicUrl) {
                    publicUrl = pubData.publicUrl;
                    uploadedSuccessfully = true;
                    console.log('[SYNC ENGINE] Passo A Concluído (bucket evidencias). URL pública gerada:', publicUrl);
                  }
                } else {
                  lastStorageError = uploadRes.error;
                  console.warn('[SYNC ENGINE] Aviso no upload para bucket evidencias:', uploadRes.error.message);
                }
              } catch (upEx: any) {
                lastStorageError = upEx;
                console.warn('[SYNC ENGINE] Exceção no upload para bucket evidencias:', upEx?.message);
              }

              // 2. Fallback para bucket secundário 'documentos-e-midias' (apenas se não for erro 413 EntityTooLarge nem Auth/RLS)
              if (!uploadedSuccessfully && !isPayloadTooLargeError(lastStorageError) && !this.isRlsOrAuthError(lastStorageError)) {
                try {
                  const secRes = await supabase.storage
                    .from('documentos-e-midias')
                    .upload(storagePath, safeBlob, {
                      cacheControl: '3600',
                      upsert: true,
                      contentType: safeMime
                    });
                  if (!secRes.error) {
                    const { data: secPub } = supabase.storage.from('documentos-e-midias').getPublicUrl(storagePath);
                    if (secPub?.publicUrl) {
                      publicUrl = secPub.publicUrl;
                      uploadedSuccessfully = true;
                      console.log('[SYNC ENGINE] Passo A Concluído (bucket secundário documentos-e-midias):', publicUrl);
                    }
                  }
                } catch (secEx: any) {
                  console.warn('[SYNC ENGINE] Aviso no fallback documentos-e-midias:', secEx?.message);
                }
              }

              // 3. Se ambos os buckets falharem, verifica se foi 413/Auth/RLS ou queda física de internet antes de usar fallback DataURL Base64
              if (!uploadedSuccessfully) {
                if (isPayloadTooLargeError(lastStorageError)) {
                  throw Object.assign(new Error(getFileTooLargeMessage(item.file_name, safeBlob.size)), {
                    statusCode: 413,
                    code: 'EntityTooLarge'
                  });
                }
                if (this.isRlsOrAuthError(lastStorageError)) {
                  throw lastStorageError;
                }
                const isPhysicalOffline = typeof navigator !== 'undefined' && !navigator.onLine;
                if (isPhysicalOffline) {
                  throw lastStorageError || new Error('Dispositivo sem conexão física para upload');
                }
                if (item.evidencia_url && item.evidencia_url.startsWith('data:')) {
                  publicUrl = item.evidencia_url;
                  console.log('[SYNC ENGINE] Usando DataURL comprimida como fallback resiliente para garantir gravação imediata no Postgres.');
                } else {
                  const b64 = await this.blobToBase64(safeBlob);
                  if (b64 && b64.startsWith('data:')) {
                    publicUrl = b64;
                    console.log('[SYNC ENGINE] Convertido Blob em DataURL Base64 como fallback resiliente para o Postgres.');
                  } else if (lastStorageError) {
                    throw lastStorageError;
                  }
                }
              }
            }
          }

          // PASSO B (Upsert Postgres): Executa o upsert sanitizado em respostas_auditoria com UUID canônico
          const nowIso = new Date().toISOString();

          // Blindagem estrita: URLs blob: efêmeras NUNCA devem ser enviadas ao Postgres remoto
          let remoteEvidenciaUrl: string | null = isExplicitDelete ? null : (publicUrl || null);
          if (!isExplicitDelete && !remoteEvidenciaUrl && item.evidencia_url) {
            const raw = item.evidencia_url.trim();
            if (!raw.startsWith('blob:')) {
              remoteEvidenciaUrl = raw;
            }
          }

          // Se for exclusão explícita, expurga arquivos do Storage (ambos buckets) e assegura remoteEvidenciaUrl = null
          if (isExplicitDelete) {
            remoteEvidenciaUrl = null;
            try {
              const prefix1 = `evidencia_${item.auditoria_id}_${canonicalPerguntaId}`;
              const prefix2 = `${item.auditoria_id}_${canonicalPerguntaId}`;
              const [res1, res2, res3, resSec1, resSec2] = await Promise.all([
                supabase.storage.from('evidencias').list('', { search: prefix1 }),
                supabase.storage.from('evidencias').list('', { search: prefix2 }),
                supabase.storage.from('evidencias').list('evidencias', { search: prefix2 }),
                supabase.storage.from('documentos-e-midias').list('', { search: prefix1 }),
                supabase.storage.from('documentos-e-midias').list('', { search: prefix2 })
              ]);
              const filesToDelete: string[] = [];
              if (res1.data) res1.data.forEach((f: any) => filesToDelete.push(f.name));
              if (res2.data) res2.data.forEach((f: any) => filesToDelete.push(f.name));
              if (res3.data) res3.data.forEach((f: any) => filesToDelete.push(`evidencias/${f.name}`));
              if (item.storage_path) filesToDelete.push(item.storage_path);
              if (filesToDelete.length > 0) {
                await supabase.storage.from('evidencias').remove([...new Set(filesToDelete)]);
              }

              const secFilesToDelete: string[] = [];
              if (resSec1.data) resSec1.data.forEach((f: any) => secFilesToDelete.push(f.name));
              if (resSec2.data) resSec2.data.forEach((f: any) => secFilesToDelete.push(f.name));
              if (item.storage_path) secFilesToDelete.push(item.storage_path);
              if (secFilesToDelete.length > 0) {
                await supabase.storage.from('documentos-e-midias').remove([...new Set(secFilesToDelete)]);
              }
            } catch (stDelErr) {
              console.warn('[SYNC ENGINE] Aviso ao remover arquivos do storage para item excluído:', stDelErr);
            }
          } else if (!remoteEvidenciaUrl && (item.file_blob || item.evidencia_url)) {
            // Se NÃO for exclusão e o usuário enviou uma evidência (blob/url), mas ainda não temos URL pública oficial:
            try {
              const prefix = `evidencia_${item.auditoria_id}_${canonicalPerguntaId}`;
              const { data: stFiles } = await supabase.storage.from('evidencias').list('', { limit: 5, search: prefix });
              if (stFiles && stFiles.length > 0) {
                stFiles.sort((a: any, b: any) => (b.created_at || '').localeCompare(a.created_at || ''));
                const { data: pData } = supabase.storage.from('evidencias').getPublicUrl(stFiles[0].name);
                if (pData?.publicUrl) remoteEvidenciaUrl = pData.publicUrl;
              }
            } catch (searchErr) {
              console.warn('[SYNC ENGINE] Aviso ao verificar storage para URL pública:', searchErr);
            }
          }

          let targetAuditoriaId = item.auditoria_id;
          if (targetAuditoriaId && (targetAuditoriaId.startsWith('mock-') || targetAuditoriaId.startsWith('assigned-pend-') || targetAuditoriaId.startsWith('temp-'))) {
            try {
              const cachedAud = await db.cached_auditorias.get(targetAuditoriaId);
              const targetPropId = cachedAud?.propriedade_id;
              if (targetPropId && !targetPropId.startsWith('mock-')) {
                const { data: realAudit } = await supabase
                  .from('auditorias')
                  .select('id')
                  .eq('propriedade_id', targetPropId)
                  .order('created_at', { ascending: false })
                  .limit(1)
                  .maybeSingle();

                if (realAudit?.id) {
                  console.log(`[SYNC ENGINE] Reconciliado ID sintético no journal: '${targetAuditoriaId}' -> '${realAudit.id}'`);
                  targetAuditoriaId = realAudit.id;
                } else {
                  const { data: createdAudit } = await supabase
                    .from('auditorias')
                    .insert([{
                      propriedade_id: targetPropId,
                      status: 'Autoavaliação',
                      data_agendamento: new Date().toISOString()
                    }])
                    .select('id')
                    .maybeSingle();
                  if (createdAudit?.id) {
                    console.log(`[SYNC ENGINE] Auditoria criada para receber respostas do journal: ${createdAudit.id}`);
                    targetAuditoriaId = createdAudit.id;
                  }
                }

                if (targetAuditoriaId && targetAuditoriaId !== item.auditoria_id) {
                  await db.cached_respostas.delete([item.auditoria_id, canonicalPerguntaId]);
                  if (cachedAud) {
                    await db.cached_auditorias.put({ ...cachedAud, id: targetAuditoriaId });
                    await db.cached_auditorias.delete(item.auditoria_id);
                  }
                }
              }
            } catch (reconErr) {
              console.warn('[SYNC ENGINE] Aviso ao reconciliar auditoria sintética no journal:', reconErr);
            }
          }

          // Releitura fresca de sync_journal e cached_respostas para detectar remoção concorrente durante o upload
          let currentConforme = item.conforme ?? false;
          let currentNaoSeAplica = item.nao_se_aplica ?? false;
          let currentObservacoes = item.observacoes || '';
          let freshCachedEvidenciaUrl: string | null = null;
          let effectiveExplicitDelete = isExplicitDelete;
          try {
            const [latestJournal, freshCached] = await Promise.all([
              db.sync_journal.where('[auditoria_id+pergunta_id]').equals([item.auditoria_id, canonicalPerguntaId]).first(),
              db.cached_respostas.get([item.auditoria_id, canonicalPerguntaId])
            ]);

            if (latestJournal && (latestJournal.is_explicit_delete === true || latestJournal.evidencia_url === null)) {
              effectiveExplicitDelete = true;
            }
            if (freshCached) {
              if (freshCached.conforme !== undefined && freshCached.conforme !== null) {
                currentConforme = freshCached.conforme;
              }
              if (freshCached.nao_se_aplica !== undefined) {
                currentNaoSeAplica = freshCached.nao_se_aplica;
              }
              if (freshCached.observacoes) {
                currentObservacoes = freshCached.observacoes;
              }
              if (freshCached.evidencia_url === null) {
                const cachedMs = new Date(freshCached.updated_at || 0).getTime();
                const itemMs = new Date(item.updated_at || 0).getTime();
                if (cachedMs > itemMs) {
                  effectiveExplicitDelete = true;
                }
              } else if (freshCached.evidencia_url && typeof freshCached.evidencia_url === 'string' && !freshCached.evidencia_url.startsWith('blob:')) {
                freshCachedEvidenciaUrl = freshCached.evidencia_url;
              }
            }
          } catch {}

          // Se foi removido durante o upload, apaga o arquivo recém-subido do Storage antes do upsert
          if (effectiveExplicitDelete && !isExplicitDelete && item.storage_path) {
            try {
              const cleanStoragePath = item.storage_path.replace(/^evidencias\//, '');
              await Promise.all([
                supabase.storage.from('evidencias').remove([cleanStoragePath]),
                supabase.storage.from('documentos-e-midias').remove([cleanStoragePath])
              ]);
            } catch {}
          }

          let finalEvidenciaUrl: string | null = effectiveExplicitDelete
            ? null
            : (remoteEvidenciaUrl || freshCachedEvidenciaUrl || (item.evidencia_url && !item.evidencia_url.startsWith('blob:') ? item.evidencia_url : null));

          // Consolidação multi-anexo (evidencias JSONB)
          const removedSet = new Set(item.removed_urls || []);
          let finalEvidencias: EvidenceAttachment[] = [];
          if (!effectiveExplicitDelete) {
            const baseList = extractEvidenceList({
              evidencias: item.evidencias,
              evidencia_url: finalEvidenciaUrl,
              evidencia_uploaded_at: nowIso,
              updated_at: nowIso
            });
            const mergedList: EvidenceAttachment[] = [];
            const seenUrls = new Set<string>();

            for (const ev of baseList) {
              const mapped = previewToRemoteUrl.get(ev.url) || ev.url;
              if (!mapped || mapped.startsWith('blob:') || removedSet.has(mapped) || removedSet.has(ev.url)) continue;
              if (!seenUrls.has(mapped)) {
                seenUrls.add(mapped);
                mergedList.push({ ...ev, url: mapped });
              }
            }
            for (const up of uploadedMultiAttachments) {
              if (!removedSet.has(up.url) && !seenUrls.has(up.url)) {
                seenUrls.add(up.url);
                mergedList.push(up);
              }
            }
            if (finalEvidenciaUrl && !finalEvidenciaUrl.startsWith('blob:') && !removedSet.has(finalEvidenciaUrl) && !seenUrls.has(finalEvidenciaUrl)) {
              seenUrls.add(finalEvidenciaUrl);
              mergedList.push({ url: finalEvidenciaUrl, uploaded_at: nowIso });
            }
            finalEvidencias = mergedList.slice(0, MAX_EVIDENCES_PER_CRITERION);
            finalEvidenciaUrl = finalEvidencias[0]?.url || null;
          }

          const payload: any = {
            auditoria_id: targetAuditoriaId,
            pergunta_id: canonicalPerguntaId, // UUID canônico garantido!
            conforme: currentConforme ?? false, // Impede violação de NOT NULL (Erro 23502)
            nao_se_aplica: currentNaoSeAplica ?? false,
            observacoes: currentObservacoes || '',
            updated_at: nowIso
          };

          // BLINDAGEM DE OURO: Só inclui evidencia_url/evidencias se for exclusão explícita OU se tiver URLs válidas.
          // NUNCA envia evidencia_url: null quando for apenas alteração de conformidade/observação!
          if (effectiveExplicitDelete) {
            payload.evidencia_url = null;
            payload.evidencias = [];
          } else if (finalEvidencias.length > 0) {
            payload.evidencias = finalEvidencias;
            payload.evidencia_url = finalEvidencias[0].url;
          } else if (finalEvidenciaUrl) {
            payload.evidencia_url = finalEvidenciaUrl;
            payload.evidencias = [{ url: finalEvidenciaUrl, uploaded_at: nowIso }];
          } else if (removedSet.size > 0) {
            payload.evidencia_url = null;
            payload.evidencias = [];
          }

          console.log('[SYNC ENGINE] Passo B: Upsert Postgres em respostas_auditoria com payload sanitizado:', payload);
          let { error: pgErr } = await supabase
            .from('respostas_auditoria')
            .upsert(payload, { onConflict: 'auditoria_id,pergunta_id' });

          // Se erro 401/RLS no Postgres, tenta refresh silencioso
          if (pgErr && this.isRlsOrAuthError(pgErr)) {
            console.log('[SYNC ENGINE] Token expirado/RLS no Postgres upsert. Tentando refresh silencioso...');
            try {
              const { data: refData } = await supabase.auth.refreshSession();
              if (refData?.session?.access_token) {
                this._currentSession = refData.session;
                this._lastAccessToken = refData.session.access_token;
                const retry = await supabase
                  .from('respostas_auditoria')
                  .upsert(payload, { onConflict: 'auditoria_id,pergunta_id' });
                pgErr = retry.error;
              }
            } catch (rErr) {
              console.warn('[SYNC ENGINE] Falha ao tentar refresh no Postgres upsert:', rErr);
            }
          }

          // Se erro 23503 (Foreign Key: auditoria_id ainda não existe na tabela remota auditorias), cria ou reconcilia a auditoria pai automaticamente via cache local (NUNCA em fazenda aleatória!)
          if (pgErr && ((pgErr as any).code === '23503' || pgErr.message?.includes('auditoria_id') || pgErr.details?.includes('auditorias'))) {
            console.warn('[SYNC ENGINE] Erro 23503 detectado (auditoria pai ausente no servidor). Reconciliando/criando auditoria pai automaticamente...');
            try {
              const ensured = await this.ensureParentAuditoriaExists(targetAuditoriaId);
              if (ensured) {
                const retryFk = await supabase
                  .from('respostas_auditoria')
                  .upsert(payload, { onConflict: 'auditoria_id,pergunta_id' });
                pgErr = retryFk.error;
              }
            } catch (fkRecErr: any) {
              if (this.isRlsOrAuthError(fkRecErr)) {
                throw fkRecErr;
              }
              console.warn('[SYNC ENGINE] Aviso ao auto-criar auditoria pai para 23503:', fkRecErr);
            }
          }

          if (pgErr) {
            console.error('[SYNC ENGINE] Erro no upsert Postgres do journal:', pgErr);
            throw pgErr;
          }

          // Atualiza updated_at da auditoria pai no Supabase para refletir imediatamente nas listagens web/mobile
          try {
            await supabase
              .from('auditorias')
              .update({ updated_at: nowIso })
              .eq('id', targetAuditoriaId);
          } catch {}

          // PASSO C (Atualização do Cache Local): Salva registro confirmado com URL definitiva em db.cached_respostas
          if (item.pergunta_id !== canonicalPerguntaId) {
            try {
              await db.cached_respostas.delete([item.auditoria_id, item.pergunta_id]);
              await removeJournalItem(item.auditoria_id, item.pergunta_id);
            } catch {}
          }

          const existingCachedForUpload = await db.cached_respostas.get([targetAuditoriaId, canonicalPerguntaId]).catch(() => undefined);
          const finalResolvedUrl = effectiveExplicitDelete ? null : (payload.evidencia_url || freshCachedEvidenciaUrl || null);
          const hadUrlBefore = Boolean(existingCachedForUpload?.evidencia_url && existingCachedForUpload.evidencia_url === finalResolvedUrl);
          const preservedUploadedAt = finalResolvedUrl
            ? (hadUrlBefore
                ? (existingCachedForUpload?.evidencia_uploaded_at || existingCachedForUpload?.data_envio || nowIso)
                : nowIso)
            : null;

          await db.cached_respostas.put({
            auditoria_id: targetAuditoriaId,
            pergunta_id: canonicalPerguntaId,
            conforme: currentConforme ?? false,
            nao_se_aplica: currentNaoSeAplica ?? false,
            observacoes: currentObservacoes || '',
            evidencia_url: finalResolvedUrl,
            evidencias: finalEvidencias,
            numero_criterio: item.numero_criterio,
            updated_at: nowIso,
            evidencia_uploaded_at: preservedUploadedAt,
            data_envio: preservedUploadedAt
          });
          console.log('[SYNC ENGINE] Passo C Concluído: Cache local atualizado com URL definitiva.');

          // PASSO D (Deleção Segura do Journal): Executa delete exclusivamente após confirmação do Postgres (status 200/201)
          if (item.id) {
            await db.sync_journal.delete(item.id);
          }
          await removeJournalItem(item.auditoria_id, canonicalPerguntaId);
          if (item.pergunta_id !== canonicalPerguntaId) {
            await removeJournalItem(item.auditoria_id, item.pergunta_id);
          }

          // Limpeza atômica de mutações legadas e arquivos de outbox órfãos para evitar pendências presas
          try {
            const companionMuts = await db.outbox_mutations
              .filter(m => m.table === 'respostas_auditoria' && 
                           m.payload?.auditoria_id === item.auditoria_id && 
                           normalizePerguntaId(m.payload?.pergunta_id) === canonicalPerguntaId)
              .toArray();
            for (const cm of companionMuts) {
              if (cm.id) await db.outbox_mutations.delete(cm.id);
              if (cm.file_ids && cm.file_ids.length > 0) {
                for (const fid of cm.file_ids) {
                  await removeFile(fid);
                }
              }
            }

            // Remove também arquivo correspondente em outbox_files caso ainda persista
            const relatedFiles = await db.outbox_files
              .filter(f => f.file_name?.includes(item.auditoria_id) && f.file_name?.includes(canonicalPerguntaId))
              .toArray();
            for (const rf of relatedFiles) {
              await removeFile(rf.id);
            }
          } catch {}
          console.log(`[SYNC ENGINE] Passo D Concluído: Item [${item.auditoria_id}, ${canonicalPerguntaId}] e dependências reconciliadas com sucesso.`);
          
          drainedCount++;
          console.groupEnd();
        } catch (itemErr: any) {
          if (isPayloadTooLargeError(itemErr)) {
            const tooLargeMsg = itemErr?.message || getFileTooLargeMessage(item.file_name);
            errorCount++;
            console.warn(`[SYNC ENGINE] Arquivo excede o limite de upload [${item.auditoria_id}, ${item.pergunta_id}]:`, tooLargeMsg);
            await markJournalItemStatus(item.auditoria_id, item.pergunta_id, 'failed', tooLargeMsg);
            this._progress = {
              ...this._progress,
              errorMessage: tooLargeMsg
            };
            console.groupEnd();
            continue;
          }

          if (this.isRlsOrAuthError(itemErr)) {
            console.warn('[SYNC ENGINE] Erro de autenticação/RLS no item do journal. Mantendo como pending e pausando ciclo.');
            await markJournalItemStatus(item.auditoria_id, item.pergunta_id, 'pending');
            hadAuthFailure = true;
            console.groupEnd();
            break;
          }

          errorCount++;
          const errMsg = itemErr?.message || String(itemErr);
          console.error(`[SYNC ENGINE] Falha ao processar item [${item.auditoria_id}, ${item.pergunta_id}] do journal:`, errMsg);

          const isNetwork = !navigator.onLine ||
            itemErr?.name === 'AbortError' ||
            errMsg.includes('Failed to fetch') ||
            errMsg.includes('Load failed') ||
            errMsg.includes('NetworkError') ||
            errMsg.includes('network connection lost') ||
            itemErr?.code === 'PGRST000';

          await markJournalItemStatus(item.auditoria_id, item.pergunta_id, 'failed', errMsg);

          if (isNetwork) {
            hadPhysicalNetworkFailure = true;
            this._consecutiveNetworkErrors++;
            console.warn('[SYNC ENGINE] Falha física de rede detectada no journal. Interrompendo ciclo sem deletar dados locais.');
            console.groupEnd();
            break; // Interrompe o ciclo sem perder nada no aparelho!
          } else {
            console.warn('[SYNC ENGINE] Erro de validação/schema no item do journal. Continuando próximos itens para não travar a fila:', errMsg);
            console.groupEnd();
          }
        }
      }

      // PASSO B (Legado): Processar arquivos remanescentes da outbox_files (se houver)
      const fileUrlMap = new Map<string, string>();

      // Pre-carrega arquivos que já subiram para o Storage em rodada anterior mas aguardam confirmação no banco
      try {
        const alreadyUploaded = await db.outbox_files
          .filter(f => f.status === 'uploaded_pending_db' && !!f.public_url)
          .toArray();
        alreadyUploaded.forEach(f => {
          if (f.public_url) fileUrlMap.set(f.id, f.public_url);
        });
      } catch (e) {}

      console.group('🔍 [DIAGNÓSTICO SYNC DE ARQUIVOS]');
      console.log('1. Itens na fila local antes do sync:', {
        arquivos: eligibleFiles.map(f => ({
          id: f.id,
          name: f.file_name,
          size: f.file_size,
          bucket: f.bucket,
          path: f.storage_path,
          status: f.status
        })),
        mutacoes: eligibleMutations.map(m => ({
          id: m.id,
          table: m.table,
          action: m.action,
          file_ids: m.file_ids,
          status: m.status
        }))
      });

      for (let i = 0; i < eligibleFiles.length; i++) {
        if (hadAuthFailure || hadPhysicalNetworkFailure) break;
        const file = eligibleFiles[i];

        // Atualiza progresso autêntico antes de iniciar a operação
        const currentPercent = Math.round((drainedCount / totalItems) * 100);
        this._progress = {
          phase: 'syncing',
          totalItems,
          completedItems: drainedCount,
          progressPercent: currentPercent,
          currentItemType: 'foto',
          currentItemLabel: `Enviando evidência (${drainedCount + 1} de ${totalItems}): ${file.file_name}`
        };
        this.notify();

        console.groupCollapsed(`[SYNC ENGINE] Arquivo #${file.id} (${file.file_name})`);
        
        // ETAPA 1 & 5: Integridade da Leitura e Inspeção do Blob
        const isBlobInstance = typeof Blob !== 'undefined' && file.file_blob instanceof Blob;
        const rawBlob = file.file_blob as any;
        console.log('2. Inspecionando Blob do arquivo:', {
          id: file.id,
          name: file.file_name,
          isBlob: isBlobInstance,
          size: rawBlob?.size ?? file.file_size,
          type: rawBlob?.type ?? file.file_type,
          constructor: rawBlob?.constructor?.name
        });

        console.log('3. Tentando upload no Storage bucket:', file.bucket, 'caminho:', file.storage_path);

        try {
          // Validação de integridade do blob
          if (!file.file_blob || (file.file_blob as any).size === 0) {
            console.error('[SYNC ENGINE] Arquivo com blob vazio ou corrompido. Isolando na DLQ.');
            await markFileDeadLetter(file.id, 'Arquivo corrompido ou nulo na fila local', 'CORRUPT_BLOB');
            errorCount++;
            console.groupEnd();
            continue; // AVANÇA PARA O PRÓXIMO ITEM!
          }

          await markFileStatus(file.id, 'uploading');
          let publicUrl = (file.status === 'uploaded_pending_db' && file.public_url) ? file.public_url : '';
          const blobSize = file.file_blob ? ((file.file_blob as any).size || 0) : (file.file_size || 0);

          // LOG DETALHADO MANDATÓRIO: tamanho do Blob, bucket e caminho de destino
          console.log(`[SYNC ENGINE] Upload Storage: Arquivo #${file.id}`, {
            nome: file.file_name,
            bucket: file.bucket,
            caminhoDestino: file.storage_path,
            tamanhoBytes: blobSize,
            tipoMime: file.file_type || 'image/jpeg'
          });

          if (blobSize > MAX_UPLOAD_FILE_SIZE_BYTES) {
            const tooLargeMsg = getFileTooLargeMessage(file.file_name, blobSize);
            console.warn(`[SYNC ENGINE] Arquivo #${file.id} excede limite de 10 MB. Isolando na DLQ:`, tooLargeMsg);
            await markFileDeadLetter(file.id, tooLargeMsg, 413);
            this._progress = { ...this._progress, errorMessage: tooLargeMsg };
            errorCount++;
            console.groupEnd();
            continue;
          }

          // Upload no bucket designado com proteção de try/catch contra exceções de fetch/rede
          let upErr: any = null;
          if (publicUrl) {
            console.log('[SYNC ENGINE] Arquivo já enviado para o Storage previamente. Reutilizando URL pública:', publicUrl);
          } else {
            try {
              const uploadRes = await supabase.storage
              .from(file.bucket)
              .upload(file.storage_path, file.file_blob, {
                cacheControl: '3600',
                upsert: true,
                contentType: file.file_type || 'image/jpeg'
              });
            upErr = uploadRes.error;
            console.log('4. Resposta Storage (bucket principal):', { data: uploadRes.data, error: uploadRes.error });
          } catch (storageEx: any) {
            console.warn(`[SYNC ENGINE] Exceção direta no upload ao bucket '${file.bucket}':`, storageEx?.message);
            upErr = storageEx;
            console.log('4. Resposta Storage (exceção):', { error: storageEx });
          }
          }
          let finalUpErr = upErr;

          // Se erro 401/RLS / JWT expirado, tenta renovação silenciosa de token
          if (finalUpErr && this.isRlsOrAuthError(finalUpErr)) {
            console.log('[SYNC ENGINE] Token expirado/RLS no upload. Tentando refresh silencioso...');
            try {
              const { data: refData, error: refErr } = await supabase.auth.refreshSession();
              if (!refErr && refData?.session?.access_token) {
                this._currentSession = refData.session;
                this._lastAccessToken = refData.session.access_token;
                try {
                  const { error: retryUpErr } = await supabase.storage
                    .from(file.bucket)
                    .upload(file.storage_path, file.file_blob, {
                      cacheControl: '3600',
                      upsert: true,
                      contentType: file.file_type || 'image/jpeg'
                    });
                  finalUpErr = retryUpErr;
                } catch (retryEx: any) {
                  finalUpErr = retryEx;
                }
              }
            } catch (e) {
              console.warn('[SYNC ENGINE] Falha ao tentar refresh no upload:', e);
            }

            if (finalUpErr && this.isRlsOrAuthError(finalUpErr)) {
              console.warn('[SYNC ENGINE] Erro de autenticação/RLS persistente no upload de arquivo. Preservando como pending.');
              await markFileStatus(file.id, file.public_url ? 'uploaded_pending_db' : 'pending');
              hadAuthFailure = true;
              console.groupEnd();
              break;
            }
          }

          if (!finalUpErr) {
            const { data } = supabase.storage
              .from(file.bucket)
              .getPublicUrl(file.storage_path);
            publicUrl = data?.publicUrl || '';
            console.log(`[SYNC ENGINE] Upload no bucket principal '${file.bucket}' concluído com sucesso:`, publicUrl);
          } else if (isPayloadTooLargeError(finalUpErr)) {
            const tooLargeMsg = getFileTooLargeMessage(file.file_name, blobSize);
            console.warn(`[SYNC ENGINE] Arquivo #${file.id} rejeitado com 413 EntityTooLarge. Isolando na DLQ:`, tooLargeMsg);
            await markFileDeadLetter(file.id, tooLargeMsg, 413);
            this._progress = { ...this._progress, errorMessage: tooLargeMsg };
            errorCount++;
            console.groupEnd();
            continue;
          } else {
            console.warn(`[SYNC ENGINE] Falha no upload do bucket principal '${file.bucket}': ${finalUpErr.message || JSON.stringify(finalUpErr)}`);

            // Tenta o bucket secundário padrão do projeto
            try {
              const { error: secErr } = await supabase.storage
                .from('documentos-e-midias')
                .upload(file.storage_path, file.file_blob, {
                  cacheControl: '3600',
                  upsert: true,
                  contentType: file.file_type || 'image/jpeg'
                });

              if (!secErr) {
                const { data: secData } = supabase.storage
                  .from('documentos-e-midias')
                  .getPublicUrl(file.storage_path);
                publicUrl = secData?.publicUrl || '';
                console.log('[SYNC ENGINE] Upload no bucket secundário concluído com sucesso:', publicUrl);
              } else {
                console.warn('[SYNC ENGINE] Bucket secundário também falhou:', secErr.message);
              }
            } catch (secEx: any) {
              console.warn('[SYNC ENGINE] Exceção ao tentar bucket secundário:', secEx?.message);
            }

            if (!publicUrl) {
              // Fallback Data URL Base64 para não perder a foto do técnico
              console.warn('[SYNC ENGINE] Storage indisponível/rejeitado. Convertendo para fallback Base64...');
              try {
                publicUrl = await this.blobToBase64(file.file_blob);
              } catch (b64Err) {
                console.error('[SYNC ENGINE] Falha ao converter para Base64:', b64Err);
              }
            }
          }

          if (publicUrl) {
            fileUrlMap.set(file.id, publicUrl);

            // Verifica se há alguma mutação pendente na fila que processe este arquivo
            const hasPendingMutation = eligibleMutations.some(m => m.file_ids && m.file_ids.includes(file.id));
            if (!hasPendingMutation) {
              console.log(`[SYNC ENGINE] Arquivo #${file.id} sem mutação pendente vinculada. Reconciliando com o banco...`);
              const pathOrName = file.storage_path || file.file_name || '';
              const match = pathOrName.match(/evidencia_([0-9a-fA-F-]+)_([0-9a-fA-F-]+)/);
              if (match) {
                const audId = match[1];
                const rawPergId = match[2];
                const canonPergId = normalizePerguntaId(rawPergId);
                const nowIso = new Date().toISOString();

                try {
                  const [latestJournal, cached] = await Promise.all([
                    db.sync_journal.where('[auditoria_id+pergunta_id]').equals([audId, canonPergId]).first(),
                    db.cached_respostas.get([audId, canonPergId])
                  ]);

                  if (latestJournal && (latestJournal.is_explicit_delete === true || latestJournal.evidencia_url === null)) {
                    console.log(`[SYNC ENGINE] Arquivo órfão ${file.id} descartado pois a evidência foi excluída pelo usuário.`);
                    await removeFile(file.id);
                    drainedCount++;
                    console.groupEnd();
                    continue;
                  }

                  await this.ensureParentAuditoriaExists(audId);

                  const { error: reconUpsertErr } = await supabase
                    .from('respostas_auditoria')
                    .upsert({
                      auditoria_id: audId,
                      pergunta_id: canonPergId,
                      conforme: cached?.conforme ?? false,
                      nao_se_aplica: cached?.nao_se_aplica ?? false,
                      observacoes: cached?.observacoes || '',
                      evidencia_url: publicUrl,
                      updated_at: nowIso
                    }, { onConflict: 'auditoria_id,pergunta_id' });

                  if (reconUpsertErr) {
                    await markFileStatus(file.id, 'uploaded_pending_db', publicUrl, reconUpsertErr.message);
                    if (this.isRlsOrAuthError(reconUpsertErr)) {
                      hadAuthFailure = true;
                      console.groupEnd();
                      break;
                    }
                    errorCount++;
                    console.groupEnd();
                    continue;
                  }

                  await db.cached_respostas.put({
                    auditoria_id: audId,
                    pergunta_id: canonPergId,
                    conforme: cached?.conforme ?? false,
                    nao_se_aplica: cached?.nao_se_aplica ?? false,
                    observacoes: cached?.observacoes || '',
                    numero_criterio: cached?.numero_criterio,
                    evidencia_url: publicUrl,
                    updated_at: nowIso,
                    evidencia_uploaded_at: cached?.evidencia_uploaded_at || nowIso,
                    data_envio: cached?.data_envio || nowIso
                  });
                  console.log(`[SYNC ENGINE] Reconciliação direta de evidência concluída para ${audId} / ${canonPergId}`);
                } catch (reconErr: any) {
                  await markFileStatus(file.id, 'uploaded_pending_db', publicUrl, reconErr?.message);
                  if (this.isRlsOrAuthError(reconErr)) {
                    hadAuthFailure = true;
                    console.groupEnd();
                    break;
                  }
                  errorCount++;
                  console.warn('[SYNC ENGINE] Aviso ao atualizar respostas_auditoria diretamente:', reconErr);
                  console.groupEnd();
                  continue;
                }
              }

              await removeFile(file.id);
              drainedCount++;
              this._consecutiveNetworkErrors = 0;
              console.log(`[SYNC ENGINE] [2PC - Concluído] Arquivo órfão ${file.id} reconciliado e purgado do IndexedDB.`);
              console.groupEnd();
              continue;
            }

            // CORREÇÃO 1: TWO-PHASE COMMIT (2PC - FASE 1)
            await markFileStatus(file.id, 'uploaded_pending_db', publicUrl);
            drainedCount++;
            await this.notify();
            this._consecutiveNetworkErrors = 0;
            console.log('[SYNC ENGINE] [2PC - Fase 1] Arquivo salvo no Storage. Deleção travada até confirmação da mutação Postgres:', {
              id: file.id,
              url: publicUrl.startsWith('data:') ? 'Data URL (Base64)' : publicUrl
            });
            console.groupEnd();
            continue;
          } else {
            console.warn('[SYNC ENGINE] Falha ao gerar URL. Isolando na fila e avançando para o próximo item...');
            const nextAttempts = (file.attempts || 0) + 1;
            const backoffSec = this.calculateBackoffSeconds(nextAttempts);
            const nextRetry = new Date(Date.now() + backoffSec * 1000).toISOString();
            await markFileRetry(file.id, nextAttempts, nextRetry, 'storage_error', finalUpErr?.message || 'Storage inacessível');
            errorCount++;
            console.groupEnd();
            continue; // AVANÇA PARA O PRÓXIMO ITEM! NÃO TRAVA A FILA!
          }
        } catch (fErr: any) {
          console.error('[SYNC ENGINE] Falha física ou exceção no upload do arquivo:', fErr);
          const isPhysicalNet = typeof navigator !== 'undefined' && !navigator.onLine;

          if (isPhysicalNet) {
            hadPhysicalNetworkFailure = true;
            this._consecutiveNetworkErrors++;
            const nextAttempts = (file.attempts || 0) + 1;
            const backoffSec = this.calculateBackoffSeconds(nextAttempts);
            const nextRetry = new Date(Date.now() + backoffSec * 1000).toISOString();
            await markFileRetry(file.id, nextAttempts, nextRetry, 'network_timeout', fErr.message);
            errorCount++;
            console.groupEnd();
            break;
          } else {
            // Tenta fallback Base64 antes de isolar
            try {
              const b64 = await this.blobToBase64(file.file_blob);
              if (b64) {
                fileUrlMap.set(file.id, b64);
                // CORREÇÃO 1: TWO-PHASE COMMIT - Preserva Blob físico até confirmação do Postgres
                await markFileStatus(file.id, 'uploaded_pending_db', b64);
                drainedCount++;
                await this.notify();
                console.log('[SYNC ENGINE] [2PC - Fase 1] Arquivo recuperado via Base64 após exceção (deleção retida até confirmação no Postgres)!');
                console.groupEnd();
                continue;
              }
            } catch {}

            await markFileDeadLetter(file.id, fErr.message || 'Erro no upload', 'STORAGE_EXCEPTION');
            errorCount++;
            console.groupEnd();
            continue; // AVANÇA PARA O PRÓXIMO ITEM!
          }
        }
      }

      // PASSO C: Processar Mutações Filhas no Postgres (respostas_auditoria, pendencias, etc.)
      const shouldAttemptMutations = !hadAuthFailure && (!hadPhysicalNetworkFailure || (typeof navigator !== 'undefined' && navigator.onLine));
      if (shouldAttemptMutations && childMutations.length > 0) {
        await processMutationsList(childMutations, fileUrlMap);
      }

      this._lastSyncTime = new Date();
    } catch (globalErr: any) {
      console.error('[SyncEngine] Erro global durante sincronização:', globalErr);
      this._lastError = globalErr.message || 'Erro desconhecido';
    } finally {
      this._isSyncing = false;
      this._syncStartTime = 0;
      const counts = await getPendingCounts();

      if (hadAuthFailure) {
        this._progress = {
          phase: 'auth_required',
          totalItems,
          completedItems: drainedCount,
          progressPercent: totalItems > 0 ? Math.round((drainedCount / totalItems) * 100) : 0,
          errorMessage: 'Sessão expirada. Faça login novamente para transmitir os dados de campo salvos no aparelho.',
          deadLetterCount: counts.deadLetter
        };
        this.notify();
      } else if (counts.total === 0) {
        // TUDO ATUALIZADO NO BANCO DE DADOS (0 PENDÊNCIAS)
        this._connectionState = 'ONLINE';
        this._isOnline = true;
        this._consecutiveNetworkErrors = 0;

        this._progress = {
          phase: drainedCount > 0 ? 'success' : 'idle',
          totalItems: drainedCount,
          completedItems: drainedCount,
          progressPercent: 100,
          lastDrainedCount: drainedCount,
          deadLetterCount: 0
        };
        this.notify();

        if (this._successTimerId) clearTimeout(this._successTimerId);
        if (drainedCount > 0) {
          this._successTimerId = setTimeout(() => {
            if (this._progress.phase === 'success') {
              this._progress = {
                phase: this._connectionState === 'OFFLINE' ? 'offline' : 'idle',
                totalItems: 0,
                completedItems: 0,
                progressPercent: 0,
                deadLetterCount: 0
              };
              this.notify();
            }
          }, 3000);
        }
      } else if (errorCount === 0 && drainedCount > 0) {
        this._connectionState = 'ONLINE';
        this._isOnline = true;
        this._consecutiveNetworkErrors = 0;

        this._progress = {
          phase: 'success',
          totalItems,
          completedItems: drainedCount,
          progressPercent: 100,
          lastDrainedCount: drainedCount,
          deadLetterCount: counts.deadLetter
        };
        this.notify();

        if (this._successTimerId) clearTimeout(this._successTimerId);
        this._successTimerId = setTimeout(() => {
          if (this._progress.phase === 'success') {
            this._progress = {
              phase: this._connectionState === 'OFFLINE' ? 'offline' : 'idle',
              totalItems: 0,
              completedItems: 0,
              progressPercent: 0,
              deadLetterCount: counts.deadLetter
            };
            this.notify();
          }
        }, 3000);
      } else if (errorCount > 0) {
        const hasDeadLetter = counts.deadLetter > 0;
        const msg = hadPhysicalNetworkFailure
          ? 'Oscilação de conexão. Itens restantes serão reenviados automaticamente.'
          : this._progress.errorMessage && isPayloadTooLargeError({ message: this._progress.errorMessage })
          ? this._progress.errorMessage
          : hasDeadLetter
          ? `${counts.deadLetter} item(ns) com pendência de validação/dados.`
          : `${errorCount} item(ns) aguardando nova tentativa.`;

        this._progress = {
          phase: hadPhysicalNetworkFailure ? 'partial_failure' : (hasDeadLetter ? 'error' : 'partial_failure'),
          totalItems,
          completedItems: drainedCount,
          progressPercent: totalItems > 0 ? Math.round((drainedCount / totalItems) * 100) : 0,
          errorMessage: msg,
          deadLetterCount: counts.deadLetter
        };
        this.notify();
      } else {
        this.notify();
      }

      // Dispara evento global de conclusão de ciclo para atualizar telas abertas (Documentação, Auditorias, etc.)
      if (typeof window !== 'undefined' && drainedCount > 0) {
        window.dispatchEvent(new CustomEvent('ms:sync-complete', {
          detail: { drainedCount, errorCount, counts }
        }));
        window.dispatchEvent(new CustomEvent('ms:outbox-changed'));
      }

      // Se novos itens entraram enquanto esta sincronização estava rodando, dispara novo ciclo imediatamente (exceto se bloqueado por auth)
      if (!hadAuthFailure && this._hasPendingResync && (typeof navigator === 'undefined' || navigator.onLine)) {
        this._hasPendingResync = false;
        setTimeout(() => {
          this.syncNow(true);
        }, 150);
      }
    }

    return {
      success: errorCount === 0,
      drained: drainedCount,
      errors: errorCount
    };
  };

  this._activeSyncPromise = executeSync();
  try {
    return await this._activeSyncPromise;
  } finally {
    this._activeSyncPromise = null;
  }
}
}

export const syncEngine = new SyncEngine();

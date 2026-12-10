import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useToast } from '../../context/ToastContext';
import DocumentsExplorer, { type DocumentExplorerItem } from '../../components/documentos/DocumentsExplorer';

export default function GestorDocumentos() {
  const { success, error } = useToast();
  const [loading, setLoading] = useState(true);
  const [documentos, setDocumentos] = useState<DocumentExplorerItem[]>([]);
  const [propriedades, setPropriedades] = useState<any[]>([]);

  useEffect(() => {
    fetchInitialData();
  }, []);

  const fetchInitialData = async () => {
    setLoading(true);
    try {
      const { data: propsData } = await supabase
        .from('propriedades')
        .select('id, nome_fazenda, nome_produtor')
        .order('nome_fazenda');

      if (propsData) setPropriedades(propsData);

      let genDocs: any[] | null = null;
      try {
        const { data } = await supabase
          .from('documentos_propriedade')
          .select(`
            id,
            nome,
            categoria,
            propriedade_id,
            arquivo_url,
            created_at,
            propriedades (
              nome_fazenda,
              nome_produtor
            )
          `)
          .order('created_at', { ascending: false });
        genDocs = data;
      } catch (e) {
        console.warn('Tabela documentos_propriedade inacessível:', e);
      }

      const { data: respData } = await supabase
        .from('respostas_auditoria')
        .select(`
          id,
          evidencia_url,
          created_at,
          updated_at,
          auditorias (
            propriedade_id,
            status,
            propriedades (
              nome_fazenda,
              nome_produtor
            )
          ),
          perguntas_rtrs (
            numero_criterio,
            secao,
            enunciado
          )
        `)
        .not('evidencia_url', 'is', null)
        .order('created_at', { ascending: false });

      const { data: pendsData } = await supabase
        .from('pendencias')
        .select(`
          id,
          propriedade_id,
          titulo,
          evidencia_url,
          status,
          created_at,
          propriedades (
            nome_fazenda,
            nome_produtor
          )
        `)
        .not('evidencia_url', 'is', null)
        .order('created_at', { ascending: false });

      const list: DocumentExplorerItem[] = [];

      if (genDocs) {
        genDocs.forEach((d: any) => {
          list.push({
            id: d.id,
            nome: d.nome,
            categoria: d.categoria,
            propriedade_id: d.propriedade_id,
            fazendaNome: d.propriedades?.nome_fazenda || 'Geral',
            produtorNome: d.propriedades?.nome_produtor || 'N/A',
            arquivo_url: d.arquivo_url,
            origem: 'Armazenamento Geral',
            data: d.created_at,
            podeDeletar: true,
          });
        });
      }

      if (respData) {
        respData.forEach((r: any) => {
          list.push({
            id: `resp-${r.id}`,
            nome: `Princípio ${(r.perguntas_rtrs as any)?.secao || 'RTRS'} - Critério ${(r.perguntas_rtrs as any)?.numero_criterio || 'N/A'}`,
            categoria: 'Checklist RTRS',
            propriedade_id: r.auditorias?.propriedade_id,
            fazendaNome: r.auditorias?.propriedades?.nome_fazenda || 'Fazenda',
            produtorNome: r.auditorias?.propriedades?.nome_produtor || 'N/A',
            arquivo_url: r.evidencia_url,
            origem: r.auditorias?.status === 'Autoavaliação' ? 'Autoavaliação RTRS' : 'Auditoria In Loco',
            data: (r as any).updated_at || r.created_at,
            podeDeletar: false,
          });
        });
      }

      if (pendsData) {
        pendsData.forEach((p: any) => {
          list.push({
            id: `pend-${p.id}`,
            nome: p.titulo,
            categoria: 'Regularização',
            propriedade_id: p.propriedade_id,
            fazendaNome: p.propriedades?.nome_fazenda || 'Fazenda',
            produtorNome: p.propriedades?.nome_produtor || 'N/A',
            arquivo_url: p.evidencia_url,
            origem: `Resolução de Pendência (${p.status})`,
            data: p.created_at,
            podeDeletar: false,
          });
        });
      }

      list.sort((a, b) => new Date(b.data || 0).getTime() - new Date(a.data || 0).getTime());
      setDocumentos(list);
    } catch (err) {
      console.error('Erro ao carregar documentos do gestor:', err);
      error('Erro ao carregar histórico de documentos.');
    } finally {
      setLoading(false);
    }
  };

  const handleUploadNewDocument = async ({
    nome,
    categoria,
    propriedade_id,
    file,
  }: {
    nome: string;
    categoria: string;
    propriedade_id: string;
    file: File;
  }) => {
    try {
      const rawExt = (file.name.split('.').pop() || 'pdf')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
      const fileExt = rawExt === 'jpeg' ? 'jpg' : rawExt || 'pdf';
      const filePath = `doc_gestor_${propriedade_id}_${Date.now()}.${fileExt}`;
      const mimeType =
        file.type && file.type !== 'text/plain'
          ? file.type
          : fileExt === 'png'
          ? 'image/png'
          : fileExt === 'pdf'
          ? 'application/pdf'
          : fileExt === 'webp'
          ? 'image/webp'
          : 'image/jpeg';

      let urlToSave = '';
      try {
        const { error: upErr } = await supabase.storage
          .from('evidencias')
          .upload(filePath, file, { cacheControl: '3600', upsert: true, contentType: mimeType });

        if (!upErr) {
          const {
            data: { publicUrl },
          } = supabase.storage.from('evidencias').getPublicUrl(filePath);
          urlToSave = publicUrl;
        } else {
          const { error: secErr } = await supabase.storage
            .from('documentos-e-midias')
            .upload(filePath, file, { cacheControl: '3600', upsert: true, contentType: mimeType });
          if (!secErr) {
            const {
              data: { publicUrl },
            } = supabase.storage.from('documentos-e-midias').getPublicUrl(filePath);
            urlToSave = publicUrl;
          }
        }
      } catch (stgErr) {
        console.warn('Erro ao enviar para o storage:', stgErr);
      }

      if (!urlToSave) {
        error('Falha ao subir arquivo para a nuvem. Verifique sua conexão e tente novamente.');
        return;
      }

      const { data, error: dbErr } = await supabase
        .from('documentos_propriedade')
        .insert([
          {
            propriedade_id,
            nome,
            categoria,
            arquivo_url: urlToSave,
          },
        ])
        .select(`
          id,
          nome,
          categoria,
          propriedade_id,
          arquivo_url,
          created_at,
          propriedades (
            nome_fazenda,
            nome_produtor
          )
        `)
        .single();

      if (dbErr) throw dbErr;

      if (data) {
        const newObj: DocumentExplorerItem = {
          id: data.id,
          nome: data.nome,
          categoria: data.categoria,
          propriedade_id: data.propriedade_id,
          fazendaNome: (data.propriedades as any)?.nome_fazenda || 'Geral',
          produtorNome: (data.propriedades as any)?.nome_produtor || 'N/A',
          arquivo_url: data.arquivo_url,
          origem: 'Armazenamento Geral',
          data: data.created_at,
          podeDeletar: true,
        };
        setDocumentos((prev) => [newObj, ...prev]);
      }

      success('Documento arquivado com sucesso!');
    } catch (err: any) {
      console.error('Erro ao arquivar documento:', err);
      error('Erro ao salvar documento: ' + err.message);
      throw err;
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    try {
      const { error: delErr } = await supabase
        .from('documentos_propriedade')
        .delete()
        .eq('id', docId);

      if (delErr) throw delErr;

      setDocumentos((prev) => prev.filter((d) => d.id !== docId));
      success('Documento removido com sucesso!');
    } catch (err: any) {
      console.error('Erro ao deletar documento:', err);
      error('Erro ao excluir documento: ' + err.message);
    }
  };

  return (
    <DocumentsExplorer
      role="gestor"
      badgeLabel="Repositório Digital MS"
      title="Histórico de Documentação & Evidências"
      subtitle="Central de controle de laudos, licenças, CAR, fotos e comprovantes de conformidade das propriedades."
      documentos={documentos}
      propriedades={propriedades}
      loading={loading}
      onUploadDocument={handleUploadNewDocument}
      onDeleteDocument={handleDeleteDocument}
    />
  );
}

import { useRef, useEffect, useState } from 'react';
import { MapPin, AlertCircle, RefreshCw } from 'lucide-react';
import Map, { NavigationControl, Source, Layer } from 'react-map-gl/maplibre';
import type { MapRef } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { FeatureCollection } from 'geojson';

interface MapViewProps {
  farms?: FeatureCollection;
  farmsData?: FeatureCollection;
  embargoes?: FeatureCollection;
  municipalities?: FeatureCollection;
  selectedFarmId?: string | null;
  resetViewNonce?: number;
  onMapClick?: (lng: number, lat: number) => void;
  onSelectFarm?: (id: string | null) => void;
  interactive?: boolean;
  activeTab?: string;
  isVisible?: boolean;
}

// Obtém chave de API do Carto Basemaps das variáveis de ambiente (suporta VITE_CARTO_BASEMAPS_KEY e CARTO_BASEMAPS_KEY)
const cartoKey = (
  (import.meta.env.VITE_CARTO_BASEMAPS_KEY as string) ||
  (import.meta.env.CARTO_BASEMAPS_KEY as string) ||
  ''
).trim();

const keyParam = cartoKey ? `?key=${cartoKey}` : '';

// Estilo de mapa Carto Voyager de alta resolução e performance garantida
const cartoVoyagerStyle: any = {
  version: 8,
  sources: {
    'carto-voyager': {
      type: 'raster',
      tiles: [
        `https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png${keyParam}`,
        `https://b.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png${keyParam}`,
        `https://c.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png${keyParam}`,
        `https://d.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png${keyParam}`
      ],
      tileSize: 256,
      attribution: '&copy; CARTO &copy; OpenStreetMap contributors'
    }
  },
  layers: [
    {
      id: 'carto-voyager-layer',
      type: 'raster',
      source: 'carto-voyager',
      minzoom: 0,
      maxzoom: 19
    }
  ]
};

// Curva Easing de Altíssima Suavidade (Cubic Ease-In-Out para voos de câmera cinematográficos)
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export default function MapView({ farms: farmsProp, farmsData: farmsDataProp, embargoes, municipalities, selectedFarmId, resetViewNonce, onMapClick, onSelectFarm, interactive = true, activeTab, isVisible }: MapViewProps) {
  const mapRef = useRef<MapRef>(null);
  const boundsSignatureRef = useRef<string>('');
  const hasFramedOnceRef = useRef<boolean>(false);
  const farms = farmsProp || farmsDataProp;

  // Recalcular o tamanho do canvas e transicionar a câmera suavemente para enquadrar os imóveis
  const animateToBounds = (forceResize = false) => {
    if (!mapRef.current) return;

    if (forceResize) {
      try {
        mapRef.current.resize();
      } catch (e) {
        console.warn('Aviso ao redimensionar mapa:', e);
      }
    }

    if (!farms || !farms.features || farms.features.length === 0) return;

    const validFeatures = farms.features.filter(
      f => f.properties?.hasGeometry !== false && Boolean(f.geometry)
    );
    if (validFeatures.length === 0) return;

    let targetFeatures = validFeatures;
    if (selectedFarmId) {
      const match = validFeatures.filter(f => f.properties?.id === selectedFarmId);
      if (match.length === 0) return;
      targetFeatures = match;
    }

    let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
    let hasValidCoords = false;

    const processCoords = (coords: any[]) => {
      if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
        const [lng, lat] = coords;
        if (!isNaN(lng) && !isNaN(lat) && isFinite(lng) && isFinite(lat)) {
          minLng = Math.min(minLng, lng);
          minLat = Math.min(minLat, lat);
          maxLng = Math.max(maxLng, lng);
          maxLat = Math.max(maxLat, lat);
          hasValidCoords = true;
        }
      } else if (Array.isArray(coords)) {
        coords.forEach(processCoords);
      }
    };

    targetFeatures.forEach(f => {
      if (f.geometry && (f.geometry as any).coordinates) {
        processCoords((f.geometry as any).coordinates);
      }
    });

    if (hasValidCoords && isFinite(minLng) && isFinite(minLat)) {
      if (minLng === maxLng) { minLng -= 0.015; maxLng += 0.015; }
      if (minLat === maxLat) { minLat -= 0.015; maxLat += 0.015; }

      const sortedIds = targetFeatures
        .map(f => String(f.properties?.id ?? ''))
        .sort()
        .join(',');
      const signature = `${selectedFarmId || ''}|${resetViewNonce ?? 0}|${sortedIds}|${minLng.toFixed(5)},${minLat.toFixed(5)},${maxLng.toFixed(5)},${maxLat.toFixed(5)}`;

      if (signature === boundsSignatureRef.current) {
        return;
      }

      boundsSignatureRef.current = signature;
      const isFirstFrame = !hasFramedOnceRef.current;
      hasFramedOnceRef.current = true;

      try {
        const isSingle = !!selectedFarmId;
        if (isFirstFrame) {
          mapRef.current.fitBounds(
            [[minLng, minLat], [maxLng, maxLat]],
            {
              padding: isSingle ? 90 : 70,
              maxZoom: isSingle ? 14.5 : 11,
              duration: 0,
              essential: true
            }
          );
        } else if (isSingle) {
          const map = mapRef.current.getMap?.();
          const cam = map?.cameraForBounds?.(
            [[minLng, minLat], [maxLng, maxLat]],
            { padding: 90, maxZoom: 14.5 }
          );
          if (cam && cam.center && map?.flyTo) {
            map.flyTo({
              center: cam.center,
              zoom: Math.min(cam.zoom ?? 13.5, 14.5),
              curve: 1.45,
              speed: 1.1,
              duration: 1350,
              easing: easeInOutCubic,
              essential: true
            });
          } else {
            mapRef.current.fitBounds(
              [[minLng, minLat], [maxLng, maxLat]],
              {
                padding: 90,
                maxZoom: 14.5,
                duration: 1250,
                easing: easeInOutCubic,
                essential: true
              }
            );
          }
        } else {
          mapRef.current.fitBounds(
            [[minLng, minLat], [maxLng, maxLat]],
            {
              padding: 70,
              maxZoom: 11,
              duration: 1100,
              easing: easeInOutCubic,
              essential: true
            }
          );
        }
      } catch (e) {
        console.warn('Erro ao ajustar limites do mapa:', e);
      }
    }
  };

  // 1. Transição fluida de câmera ao alterar a fazenda selecionada, lista de fazendas ou filtro ativo
  useEffect(() => {
    const rafId = requestAnimationFrame(() => {
      animateToBounds(false);
    });
    return () => cancelAnimationFrame(rafId);
  }, [farms, selectedFarmId, resetViewNonce]);

  // 2. Ajuste do canvas apenas ao trocar de aba ou tornar o componente visível
  useEffect(() => {
    const isTabActive = activeTab === 'mapa' || isVisible || isVisible === undefined;
    if (isTabActive) {
      const timer = setTimeout(() => {
        animateToBounds(true);
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [activeTab, isVisible]);

  const handleClick = (e: any) => {
    const clickedFeature = e?.features?.[0];
    if (clickedFeature?.properties?.id && onSelectFarm) {
      onSelectFarm(String(clickedFeature.properties.id));
      return;
    }
    if (onMapClick && e.lngLat) {
      onMapClick(e.lngLat.lng, e.lngLat.lat);
    }
  };

  // Coordenadas centrais do Estado de Mato Grosso do Sul (MS)
  const initialViewState = {
    longitude: -54.6201,
    latitude: -20.4428,
    zoom: 6.8
  };

  return (
    <div className="w-full h-full min-h-[450px] rounded-xl overflow-hidden shadow-sm border border-gray-200 relative bg-slate-100">
      <Map
        ref={mapRef}
        initialViewState={initialViewState}
        minZoom={5}
        maxZoom={18}
        mapStyle={cartoVoyagerStyle}
        interactive={interactive}
        interactiveLayerIds={farms ? ['farms-fill', 'farms-line', 'farms-circle'] : undefined}
        onClick={handleClick}
        onLoad={() => animateToBounds(true)}
        reuseMaps
        cursor={interactive ? 'crosshair' : 'grab'}
        style={{ width: '100%', height: '100%' }}
      >
        <NavigationControl position="top-right" />

        {/* Camada dos Municípios (SHP do IBGE) */}
        {municipalities && (
          <Source id="municipalities" type="geojson" data={municipalities}>
            <Layer
              id="municipalities-fill"
              type="fill"
              paint={{
                'fill-color': '#064e3b',
                'fill-opacity': 0.05
              }}
            />
            <Layer
              id="municipalities-line"
              type="line"
              paint={{
                'line-color': '#064e3b',
                'line-opacity': 0.25,
                'line-width': 1
              }}
            />
          </Source>
        )}

        {/* Camada de Embargos (Áreas de Risco) */}
        {embargoes && (
          <Source id="embargoes" type="geojson" data={embargoes}>
            <Layer
              id="embargoes-fill"
              type="fill"
              paint={{
                'fill-color': '#ef4444',
                'fill-opacity': 0.4
              }}
            />
            <Layer
              id="embargoes-line"
              type="line"
              paint={{
                'line-color': '#b91c1c',
                'line-width': 2
              }}
            />
          </Source>
        )}

        {/* Camada das Fazendas do Produtor */}
        {farms && (
          <Source id="farms" type="geojson" data={farms}>
            {/* Preenchimento de Polígono da Fazenda */}
            <Layer
              id="farms-fill"
              type="fill"
              paint={{
                'fill-color': ['coalesce', ['get', 'color'], '#10b981'],
                'fill-opacity': selectedFarmId
                  ? ['case', ['==', ['get', 'id'], selectedFarmId], 0.34, 0.12]
                  : 0.22
              }}
            />
            {/* Linha dos Limites da Fazenda (Cor do Técnico) */}
            <Layer
              id="farms-line"
              type="line"
              paint={{
                'line-color': ['coalesce', ['get', 'color'], '#047857'],
                'line-width': selectedFarmId
                  ? ['case', ['==', ['get', 'id'], selectedFarmId], 4.5, 2.5]
                  : 3.5,
                'line-opacity': selectedFarmId
                  ? ['case', ['==', ['get', 'id'], selectedFarmId], 1, 0.55]
                  : 0.92
              }}
            />
            {/* Marcadores APENAS para geometrias do tipo Ponto (Point) - Sem bolinhas nos vértices de polígonos */}
            <Layer
              id="farms-circle"
              type="circle"
              filter={['==', '$type', 'Point']}
              paint={{
                'circle-color': ['coalesce', ['get', 'color'], '#047857'],
                'circle-radius': 7,
                'circle-stroke-width': 2,
                'circle-stroke-color': '#ffffff'
              }}
            />
          </Source>
        )}
      </Map>
    </div>
  );
}


'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DisplayMode, Segment } from '@/lib/types';

const OPACITY_KEY = 'lt.captionOpacity';
const DEFAULT_TRANSPARENCY = 30;

type PopoutKind = 'pip' | 'popup' | 'overlay';

type PictureInPictureController = {
  requestWindow: (options?: {
    width?: number;
    height?: number;
    disallowReturnToOpener?: boolean;
  }) => Promise<Window>;
  window: Window | null;
};

type CaptionPopoutProps = {
  segments: Segment[];
  mode: DisplayMode;
  fontSize: number;
  theme: string;
  onRetry: (segmentId: number) => void;
};

function pictureInPicture(): PictureInPictureController | null {
  const controller = (window as Window & { documentPictureInPicture?: PictureInPictureController }).documentPictureInPicture;
  return controller ?? null;
}

function readTransparency(): number {
  try {
    const stored = Number(localStorage.getItem(OPACITY_KEY));
    if (Number.isFinite(stored)) return Math.min(80, Math.max(0, stored));
  } catch {
    // Private mode can block localStorage. The slider still works for this visit.
  }
  return DEFAULT_TRANSPARENCY;
}

function mountCaptionDocument(target: Window, theme: string): HTMLElement {
  const doc = target.document;
  doc.documentElement.lang = 'ko';
  doc.documentElement.dataset.theme = theme;
  doc.head.replaceChildren();
  doc.title = '실시간 자막';
  document.querySelectorAll('link[rel="stylesheet"], style').forEach((node) => {
    doc.head.appendChild(node.cloneNode(true));
  });
  const base = doc.createElement('style');
  base.textContent = 'html,body{margin:0;height:100%;background:transparent;color-scheme:dark}body{overflow:hidden}';
  doc.head.appendChild(base);
  doc.body.replaceChildren();
  const mount = doc.createElement('div');
  mount.id = 'caption-root';
  mount.style.height = '100%';
  doc.body.appendChild(mount);
  return mount;
}

export function CaptionPopout({ segments, mode, fontSize, theme, onRetry }: CaptionPopoutProps) {
  const [transparency, setTransparency] = useState(DEFAULT_TRANSPARENCY);
  const [kind, setKind] = useState<PopoutKind | null>(null);
  const [mount, setMount] = useState<HTMLElement | null>(null);
  const popupRef = useRef<Window | null>(null);
  const open = kind !== null;

  useEffect(() => {
    setTransparency(readTransparency());
  }, []);

  useEffect(() => {
    const doc = mount?.ownerDocument;
    if (!doc || doc === document) return;
    doc.documentElement.dataset.theme = theme;
  }, [mount, theme]);

  useEffect(() => {
    const doc = mount?.ownerDocument;
    if (!doc || doc === document) return;
    const alpha = 1 - transparency / 100;
    doc.documentElement.style.background = `rgba(17, 17, 17, ${alpha})`;
    doc.body.style.background = `rgba(17, 17, 17, ${alpha})`;
  }, [mount, transparency]);

  useEffect(() => () => {
    const pip = pictureInPicture();
    if (pip?.window && !pip.window.closed) pip.window.close();
    if (popupRef.current && !popupRef.current.closed) popupRef.current.close();
  }, []);

  const closePopout = () => {
    const pip = pictureInPicture();
    if (pip?.window && !pip.window.closed) pip.window.close();
    if (popupRef.current && !popupRef.current.closed) popupRef.current.close();
    popupRef.current = null;
    setMount(null);
    setKind(null);
  };

  const openPopout = async () => {
    const pip = pictureInPicture();
    if (pip) {
      try {
        const pipWindow = await pip.requestWindow({
          width: 560,
          height: 320,
          disallowReturnToOpener: true,
        });
        const node = mountCaptionDocument(pipWindow, theme);
        pipWindow.addEventListener('pagehide', () => {
          setMount(null);
          setKind(null);
        }, { once: true });
        setKind('pip');
        setMount(node);
        return;
      } catch {
        setKind('overlay');
        return;
      }
    }
    const popup = window.open('', 'lt-captions', 'popup=yes,width=560,height=320');
    if (!popup) {
      setKind('overlay');
      return;
    }
    const node = mountCaptionDocument(popup, theme);
    popupRef.current = popup;
    popup.addEventListener('pagehide', () => {
      popupRef.current = null;
      setMount(null);
      setKind(null);
    }, { once: true });
    setKind('popup');
    setMount(node);
  };

  const onToggle = () => {
    if (open) {
      closePopout();
      return;
    }
    void openPopout();
  };

  const onTransparency = (next: number) => {
    const value = Math.min(80, Math.max(0, next));
    setTransparency(value);
    try {
      localStorage.setItem(OPACITY_KEY, String(value));
    } catch {
      // Ignore storage failures. The open window still uses the current value.
    }
  };

  const surface = (
    <CaptionSurface
      segments={segments}
      mode={mode}
      fontSize={fontSize}
      transparency={transparency}
      kind={kind}
      onTransparency={onTransparency}
      onClose={closePopout}
      onRetry={onRetry}
    />
  );

  return (
    <>
      <button type="button" className="desk-link" aria-pressed={open} onClick={onToggle}>
        {open ? '자막 창 닫기' : '자막 창'}
      </button>
      <label className="caption-opacity desk-bar-opacity">
        투명도
        <input
          type="range"
          min={0}
          max={80}
          step={5}
          value={transparency}
          aria-valuemin={0}
          aria-valuemax={80}
          aria-valuenow={transparency}
          aria-label="자막 창 투명도"
          onChange={(event) => onTransparency(Number(event.target.value))}
        />
      </label>
      {kind === 'overlay' ? createPortal(<div className="caption-overlay">{surface}</div>, document.body) : null}
      {mount && kind !== 'overlay' ? createPortal(surface, mount) : null}
    </>
  );
}

function CaptionSurface({
  segments,
  mode,
  fontSize,
  transparency,
  kind,
  onTransparency,
  onClose,
  onRetry,
}: {
  segments: Segment[];
  mode: DisplayMode;
  fontSize: number;
  transparency: number;
  kind: PopoutKind | null;
  onTransparency: (value: number) => void;
  onClose: () => void;
  onRetry: (segmentId: number) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const alpha = 1 - transparency / 100;

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [segments]);

  return (
    <div className="caption-float" style={{ background: `rgba(17, 17, 17, ${alpha})` }}>
      <div className="caption-float-bar">
        <strong>실시간 자막</strong>
        <label className="caption-opacity is-on-dark">
          투명도
          <input
            type="range"
            min={0}
            max={80}
            step={5}
            value={transparency}
            aria-label="자막 창 투명도"
            onChange={(event) => onTransparency(Number(event.target.value))}
          />
        </label>
        <button type="button" className="caption-float-close" onClick={onClose}>닫기</button>
      </div>
      <div ref={scrollerRef} className="caption-float-lines">
        {segments.length === 0 ? (
          <p className="caption-float-empty">듣고 있습니다. 말이 확정되면 여기에 붙습니다.</p>
        ) : segments.map((segment) => (
          <CaptionLine key={segment.id} segment={segment} mode={mode} fontSize={fontSize} onRetry={onRetry} />
        ))}
      </div>
      {kind === 'popup' && (
        <p className="caption-float-note">이 브라우저는 다른 앱 위에 고정하지 못합니다. 창을 통화 화면 위에 두세요. Chrome 또는 Edge에서는 자막 창이 위에 유지됩니다.</p>
      )}
      {kind === 'overlay' && (
        <p className="caption-float-note">이 브라우저에서는 페이지 안에만 겹칩니다. 영상 통화 중에는 Chrome 또는 Edge에서 자막 창을 여세요.</p>
      )}
    </div>
  );
}

function CaptionLine({
  segment,
  mode,
  fontSize,
  onRetry,
}: {
  segment: Segment;
  mode: DisplayMode;
  fontSize: number;
  onRetry: (segmentId: number) => void;
}) {
  const partial = segment.status === 'partial';
  const showSource = mode !== 'translation' || partial;
  const showTranslation = mode !== 'source' && !partial && (segment.translatedText || segment.status === 'failed');

  return (
    <article className="caption-float-line" style={{ fontSize }}>
      {!partial && segment.speaker && <p className="caption-float-speaker">{segment.speaker}</p>}
      {showSource && <p className={partial ? 'is-partial' : ''}>{segment.sourceText}</p>}
      {showTranslation && segment.translatedText && <p className="is-translation">{segment.translatedText}</p>}
      {!partial && segment.status === 'translating' && !segment.translatedText && <p className="is-partial">번역 중</p>}
      {segment.status === 'failed' && (
        <p className="is-failed">
          {segment.errorMessage || '번역에 실패했습니다.'}
          <button type="button" onClick={() => onRetry(segment.id)}>다시 시도</button>
        </p>
      )}
    </article>
  );
}

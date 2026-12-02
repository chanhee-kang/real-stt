'use client';

import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { DisplayMode, Segment } from '@/lib/types';

/** Window opacity 20–100 (higher = more opaque). Legacy key stored transparency 0–80. */
const OPACITY_KEY = 'lt.captionSurfaceOpacity';
const LEGACY_TRANSPARENCY_KEY = 'lt.captionOpacity';
const DEFAULT_OPACITY = 70;
const LIVE_STYLE_ID = 'caption-opacity-live';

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

type OpacityParts = {
  alpha: number;
  alphaText: string;
  chromeText: string;
  wash: string;
  shadowAlpha: string;
};

function pictureInPicture(): PictureInPictureController | null {
  const controller = (window as Window & { documentPictureInPicture?: PictureInPictureController }).documentPictureInPicture;
  return controller ?? null;
}

function clampOpacity(value: number): number {
  return Math.min(100, Math.max(20, Math.round(value)));
}

function readOpacity(): number {
  try {
    const modern = localStorage.getItem(OPACITY_KEY);
    if (modern != null) {
      const stored = Number(modern);
      if (Number.isFinite(stored)) return clampOpacity(stored);
    }
    const legacy = localStorage.getItem(LEGACY_TRANSPARENCY_KEY);
    if (legacy != null) {
      const transparency = Number(legacy);
      if (Number.isFinite(transparency)) return clampOpacity(100 - Math.min(80, Math.max(0, transparency)));
    }
  } catch {
    // Private mode can block localStorage. The slider still works for this visit.
  }
  return DEFAULT_OPACITY;
}

/** Whole-window wash + softer chrome; text stays opaque with shadow for readability. */
function opacityParts(opacity: number): OpacityParts {
  const alpha = clampOpacity(opacity) / 100;
  const alphaText = alpha.toFixed(3);
  const chrome = Math.min(1, Math.max(0.42, alpha + 0.1));
  return {
    alpha,
    alphaText,
    chromeText: chrome.toFixed(3),
    wash: `rgb(17 17 17 / ${alphaText})`,
    shadowAlpha: Math.min(0.5, alpha * 0.65).toFixed(3),
  };
}

function applyOpacityVars(style: CSSStyleDeclaration, parts: OpacityParts): void {
  style.setProperty('--caption-surface-alpha', parts.alphaText);
  style.setProperty('--caption-chrome-opacity', parts.chromeText);
  style.setProperty('--caption-window-opacity', parts.alphaText);
}

/** Paint the full caption window — transparent document + full-bleed wash + faded chrome. */
function writeCaptionOpacity(doc: Document, opacity: number, root?: HTMLElement | null): void {
  const parts = opacityParts(opacity);
  const isForeign = doc !== document;

  applyOpacityVars(doc.documentElement.style, parts);
  if (isForeign) {
    doc.documentElement.style.background = 'transparent';
    doc.documentElement.style.colorScheme = 'normal';
  }
  if (doc.body) {
    applyOpacityVars(doc.body.style, parts);
    doc.body.style.background = 'transparent';
    if (isForeign) doc.body.style.colorScheme = 'normal';
  }

  let tag = doc.getElementById(LIVE_STYLE_ID) as HTMLStyleElement | null;
  if (!tag) {
    tag = doc.createElement('style');
    tag.id = LIVE_STYLE_ID;
    doc.head.appendChild(tag);
  }

  const rules = [
    `:root{--caption-surface-alpha:${parts.alphaText};--caption-chrome-opacity:${parts.chromeText};--caption-window-opacity:${parts.alphaText}}`,
    `.caption-float{background:transparent!important;--caption-surface-alpha:${parts.alphaText};--caption-chrome-opacity:${parts.chromeText}}`,
    `.caption-float-glass{background:${parts.wash}!important}`,
    `.caption-float-bar{opacity:${parts.chromeText}}`,
    `.caption-overlay{background:transparent!important;--caption-surface-alpha:${parts.alphaText};box-shadow:0 12px 28px rgb(0 0 0 / ${parts.shadowAlpha})}`,
  ];
  if (isForeign) {
    rules.unshift(
      'html,body,#caption-root{background:transparent!important;color-scheme:normal!important}',
      '@media (display-mode: picture-in-picture){html,body,#caption-root{background:transparent!important}}',
    );
  }
  tag.textContent = rules.join('');

  if (root) {
    applyOpacityVars(root.style, parts);
    root.style.background = 'transparent';
  }
}

function mountCaptionDocument(target: Window, theme: string, opacity: number): HTMLElement {
  const doc = target.document;
  doc.documentElement.lang = 'ko';
  doc.documentElement.dataset.theme = theme;
  doc.head.replaceChildren();
  doc.title = '실시간 자막';
  document.querySelectorAll('link[rel="stylesheet"], style').forEach((node) => {
    doc.head.appendChild(node.cloneNode(true));
  });
  const base = doc.createElement('style');
  base.textContent = [
    'html,body{margin:0;height:100%;background:transparent!important;color-scheme:normal!important}',
    'body{overflow:hidden}',
    '#caption-root{height:100%;background:transparent!important}',
    '@media (display-mode: picture-in-picture){html,body,#caption-root{background:transparent!important}}',
  ].join('');
  doc.head.appendChild(base);
  doc.body.replaceChildren();
  doc.documentElement.style.background = 'transparent';
  doc.body.style.background = 'transparent';
  const mount = doc.createElement('div');
  mount.id = 'caption-root';
  mount.style.height = '100%';
  mount.style.background = 'transparent';
  doc.body.appendChild(mount);
  writeCaptionOpacity(doc, opacity, null);
  return mount;
}

export function CaptionPopout({ segments, mode, fontSize, theme, onRetry }: CaptionPopoutProps) {
  const [opacity, setOpacity] = useState(DEFAULT_OPACITY);
  const [kind, setKind] = useState<PopoutKind | null>(null);
  const [mount, setMount] = useState<HTMLElement | null>(null);
  const popupRef = useRef<Window | null>(null);
  const floatRef = useRef<HTMLDivElement | null>(null);
  const open = kind !== null;

  useEffect(() => {
    setOpacity(readOpacity());
  }, []);

  useEffect(() => {
    const doc = mount?.ownerDocument;
    if (!doc || doc === document) return;
    doc.documentElement.dataset.theme = theme;
  }, [mount, theme]);

  // Desk document + pop-out document + live float node stay in sync on every slider move.
  useEffect(() => {
    writeCaptionOpacity(document, opacity, kind === 'overlay' ? floatRef.current : null);
    const doc = mount?.ownerDocument;
    if (doc && doc !== document) writeCaptionOpacity(doc, opacity, floatRef.current);
    else if (floatRef.current) {
      const parts = opacityParts(opacity);
      applyOpacityVars(floatRef.current.style, parts);
      floatRef.current.style.background = 'transparent';
    }
  }, [mount, opacity, kind]);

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
    const currentOpacity = opacity;
    const pip = pictureInPicture();
    if (pip) {
      try {
        const pipWindow = await pip.requestWindow({
          width: 560,
          height: 320,
          disallowReturnToOpener: true,
        });
        const node = mountCaptionDocument(pipWindow, theme, currentOpacity);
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
    const node = mountCaptionDocument(popup, theme, currentOpacity);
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

  const onOpacity = (next: number) => {
    const value = clampOpacity(next);
    setOpacity(value);
    try {
      localStorage.setItem(OPACITY_KEY, String(value));
      localStorage.removeItem(LEGACY_TRANSPARENCY_KEY);
    } catch {
      // Ignore storage failures. The open window still uses the current value.
    }
    // Apply immediately so PiP/popup clones paint before the next React commit.
    writeCaptionOpacity(document, value, kind === 'overlay' ? floatRef.current : null);
    const doc = mount?.ownerDocument;
    if (doc && doc !== document) writeCaptionOpacity(doc, value, floatRef.current);
    else if (floatRef.current) {
      const parts = opacityParts(value);
      applyOpacityVars(floatRef.current.style, parts);
      floatRef.current.style.background = 'transparent';
    }
  };

  const surface = (
    <CaptionSurface
      floatRef={floatRef}
      segments={segments}
      mode={mode}
      fontSize={fontSize}
      opacity={opacity}
      kind={kind}
      onOpacity={onOpacity}
      onClose={closePopout}
      onRetry={onRetry}
    />
  );

  const parts = opacityParts(opacity);

  return (
    <>
      <button type="button" className="app-link caption-popout-toggle" aria-pressed={open} onClick={onToggle}>
        <span className="caption-popout-label-full">{open ? '자막 창 닫기' : '자막 창'}</span>
        <span className="caption-popout-label-short">{open ? '닫기' : '자막'}</span>
      </button>
      <label className="caption-opacity desk-bar-opacity">
        <span className="caption-opacity-text">불투명도</span>
        <input
          type="range"
          min={20}
          max={100}
          step={5}
          value={opacity}
          aria-valuemin={20}
          aria-valuemax={100}
          aria-valuenow={opacity}
          aria-label="자막 창 불투명도"
          onChange={(event) => onOpacity(Number(event.target.value))}
        />
        <span className="caption-opacity-value tabular-nums">{opacity}%</span>
      </label>
      {kind === 'overlay' ? createPortal(
        <div
          className="caption-overlay"
          style={{
            ['--caption-surface-alpha' as string]: parts.alphaText,
            ['--caption-chrome-opacity' as string]: parts.chromeText,
            ['--caption-window-opacity' as string]: parts.alphaText,
          }}
        >
          {surface}
        </div>,
        document.body,
      ) : null}
      {mount && kind !== 'overlay' ? createPortal(surface, mount) : null}
    </>
  );
}

function CaptionSurface({
  floatRef,
  segments,
  mode,
  fontSize,
  opacity,
  kind,
  onOpacity,
  onClose,
  onRetry,
}: {
  floatRef: RefObject<HTMLDivElement | null>;
  segments: Segment[];
  mode: DisplayMode;
  fontSize: number;
  opacity: number;
  kind: PopoutKind | null;
  onOpacity: (value: number) => void;
  onClose: () => void;
  onRetry: (segmentId: number) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const parts = opacityParts(opacity);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !scroller.isConnected || scroller.clientHeight <= 0) return;
    try {
      scroller.scrollTop = scroller.scrollHeight;
    } catch {
      // Ignore mid-unmount scroll writes in pop-out windows.
    }
  }, [segments]);

  useEffect(() => {
    const root = floatRef.current;
    if (!root) return;
    const next = opacityParts(opacity);
    applyOpacityVars(root.style, next);
    root.style.background = 'transparent';
    writeCaptionOpacity(root.ownerDocument, opacity, root);
  }, [floatRef, opacity]);

  return (
    <div
      ref={floatRef}
      className="caption-float"
      style={{
        ['--caption-surface-alpha' as string]: parts.alphaText,
        ['--caption-chrome-opacity' as string]: parts.chromeText,
        ['--caption-window-opacity' as string]: parts.alphaText,
        background: 'transparent',
      }}
    >
      <div className="caption-float-glass" aria-hidden="true" />
      <div className="caption-float-bar">
        <strong>실시간 자막</strong>
        <label className="caption-opacity is-on-dark">
          불투명도
          <input
            type="range"
            min={20}
            max={100}
            step={5}
            value={opacity}
            aria-valuemin={20}
            aria-valuemax={100}
            aria-valuenow={opacity}
            aria-label="자막 창 불투명도"
            onChange={(event) => onOpacity(Number(event.target.value))}
          />
          <span className="caption-opacity-value tabular-nums">{opacity}%</span>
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
      {kind === 'pip' && (
        <p className="caption-float-note">OS·브라우저 창 테두리(제목 표시줄)는 투명해지지 않을 수 있습니다. 창 안 자막·조작 영역만 불투명도로 비칩니다.</p>
      )}
      {kind === 'popup' && (
        <p className="caption-float-note">이 브라우저는 다른 앱 위에 고정하지 못하고, 창 프레임도 투명해지지 않을 수 있습니다. 창을 통화 화면 위에 두세요. Chrome 또는 Edge에서는 자막 창이 위에 유지됩니다.</p>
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

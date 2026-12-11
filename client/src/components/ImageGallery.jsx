// 이미지 1~5장: 화면에는 JPG 썸네일, 누르면 모달(라이트박스)로 원본. Esc·바깥 클릭으로 닫고, 여러 장이면 ← → 로 넘겨요.
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../lib/i18n.js';

function Lightbox({ images, start, onClose }) {
  const [i, setI] = useState(start);
  const n = images.length;
  const go = useCallback((d) => setI((x) => (x + d + n) % n), [n]);
  useEffect(() => {
    const key = (e) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && n > 1) go(1);
      if (e.key === 'ArrowLeft' && n > 1) go(-1);
    };
    window.addEventListener('keydown', key);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', key); document.body.style.overflow = overflow; };
  }, [go, n, onClose]);
  const im = images[i];
  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={im.alt ?? im.name ?? t('이미지')} onClick={onClose}>
      <img className="lightbox__img" src={im.url} alt={im.alt ?? im.name ?? ''} onClick={(e) => e.stopPropagation()} />
      <button type="button" className="lightbox__btn lightbox__close" onClick={onClose} aria-label={t('닫기')}>×</button>
      {n > 1 && (
        <>
          <button type="button" className="lightbox__btn lightbox__prev" onClick={(e) => { e.stopPropagation(); go(-1); }} aria-label={t('이전')}>‹</button>
          <button type="button" className="lightbox__btn lightbox__next" onClick={(e) => { e.stopPropagation(); go(1); }} aria-label={t('다음')}>›</button>
          <span className="lightbox__count">{i + 1} / {n}</span>
        </>
      )}
    </div>,
    document.body,
  );
}

// images: [{ url, thumbUrl, alt, name, width, height }]  (예전 형식 { url } 하나도 받아요)
export default function ImageGallery({ images, cover }) {
  const [open, setOpen] = useState(null);
  const list = (images ?? []).filter((im) => im?.url);
  if (!list.length) return null;
  return (
    <>
      <div className={`gallery gallery--${Math.min(list.length, 5)} ${cover ? 'gallery--cover' : ''}`}>
        {list.map((im, k) => (
          <button type="button" key={im.mediaId ?? im.url} className="gallery__item" onClick={(e) => { e.stopPropagation(); setOpen(k); }} aria-label={t('{name} 크게 보기', { name: im.alt ?? im.name ?? t('이미지') })}>
            <img src={im.thumbUrl ?? im.url} alt={im.alt ?? im.name ?? ''} loading="lazy" />
          </button>
        ))}
      </div>
      {open != null && <Lightbox images={list} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}

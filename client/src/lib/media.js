// 화면 폭 판단: 모바일(720px 이하)에서는 목록과 본문을 한 화면씩 보여줘요. CSS 의 @media (max-width: 720px) 와 같은 기준이에요.
import { useEffect, useState } from 'react';

export const MOBILE = '(max-width: 720px)';

export function useMedia(query = MOBILE) {
  const get = () => typeof window !== 'undefined' && window.matchMedia(query).matches;
  const [on, setOn] = useState(get);
  useEffect(() => {
    const m = window.matchMedia(query);
    const fn = () => setOn(m.matches);
    m.addEventListener('change', fn);
    fn();
    return () => m.removeEventListener('change', fn);
  }, [query]);
  return on;
}

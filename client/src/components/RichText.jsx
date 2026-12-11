// 트윗 본문 렌더링: #해시태그/@멘션 강조, ⟦검색어⟧ 하이라이트
const TOKEN = /(⟦[^⟧]+⟧|[#@][\w가-힣-]+)/g;

export default function RichText({ text, className = '' }) {
  const parts = text.split(TOKEN).filter(Boolean);
  return (
    <p className={`rich ${className}`}>
      {parts.map((p, i) => {
        if (p.startsWith('⟦')) return <mark key={i}>{p.slice(1, -1)}</mark>;
        if (p.startsWith('#') || p.startsWith('@')) return <a key={i} className="rich__link" href="#">{p}</a>;
        return <span key={i}>{p}</span>;
      })}
    </p>
  );
}

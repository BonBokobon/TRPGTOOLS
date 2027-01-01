// 架空の6版シート。実ページのHTMLや識別子は使わない。
const input = (n: string) => `<input disabled value="${n}">`;
const column = (label: string, a: string, b: string) =>
  `<div><div><b>${label}</b></div><div>${input(a)}</div><div>${input(b)}</div></div>`;
export const viewHtml = `<main>
  <div><div>かくう</div><div>架空 &amp; 試験</div></div>
  <div><p>職業</p><p>探偵</p></div><div><p>年齢</p><p>25歳</p></div>
  <div><p>性別</p><p>不明</p></div><div><p>身長</p><p>170</p></div>
  <div><p>体重</p><p>60</p></div><div><p>出身</p><p>架空市</p></div>
  <div><p>髪の色</p><p>黒</p></div><div><p>瞳の色</p><p>青</p></div><div><p>肌の色</p><p>白</p></div>
  <section>${"STR CON POW DEX APP SIZ INT EDU".split(" ").map((x,i)=>`<div><div>${x}</div><div>${10+i}</div></div>`).join("")}</section>
  <div>正気度<span>55/99</span>不定領域<span>44</span></div>
  <span>HP <span>13</span></span><span>MP<span>12</span></span><span>DB<span>+1D4</span></span>
  <span>アイデア<span>80</span></span><span>幸運<span>60</span></span><span>知識<span>85</span></span>
  <section>
    <div><div><b>技能名</b></div><div>目星</div><div><div>他の言語</div>${input("架空語")}</div></div>
    ${column("初期","25","1")}${column("職業","20","40")}${column("興味","10","")}
    ${column("成長","","2")}${column("他","","3")}${column("合計","55","46")}
  </section>
  <section><h2>武器</h2><div>STR</div><div>98</div><span>HP<span>88</span></span>耐久力</section>
  <section><h2>所持品</h2><p>職業</p><p>別の値</p></section>
  <section><h2>メモ</h2>HP STR 耐久力 MOV ビルド Loading...</section>
</main>`;

export function martialArtsHtml(second = "武道（組み技）") {
  return viewHtml.replace("目星", "武道（立ち技）")
    .replace(`<div>他の言語</div>${input("架空語")}`, second);
}

export function locksmithHtml({base=1,occupation=20,interest=0,growth=0,other=-5,total=16} = {}) {
  const values = [base, occupation, interest, growth, other, total];
  const labels = ["初期", "職業", "興味", "成長", "他", "合計"];
  const cells = labels.map((label,i) => `<div><div><b>${label}</b></div><div>${input(String(values[i]))}</div></div>`).join("");
  return viewHtml.replace(/<section>\s*<div><div><b>技能名[\s\S]*?<\/section>/,
    `<section><div><div><b>技能名</b></div><div>鍵開け</div></div>${cells}</section>`);
}

export interface PaletteEntry { name: string; expression: string }
export interface PaletteLineError { line: number; input: string; reason: string }

const segments = new Intl.Segmenter("ja", {granularity:"grapheme"});
const encoder = new TextEncoder();

/** Validate the complete editor input without resolving variables or rolling dice. */
export function parseBoardPalette(text: string): { entries: PaletteEntry[]; errors: PaletteLineError[] } {
  const entries: PaletteEntry[] = [];
  const errors: PaletteLineError[] = [];
  let count = 0;
  for (const [index, input] of text.split(/\r\n?|\n/).entries()) {
    const row = input.trim();
    if (!row) continue;
    const split = row.search(/[ \t　]/);
    const name = split < 0 ? row : row.slice(0, split);
    const expression = split < 0 ? "" : row.slice(split).trim();
    const reasons: string[] = [];
    if (++count > 20) reasons.push("コマンドは20件までです。");
    if (/[\s\x00-\x1f\x7f]/.test(name)) reasons.push("名前に空白や制御文字は使えません。");
    let length = 0;
    for (const _ of segments.segment(name)) {
      if (++length > 20) { reasons.push("名前は20文字以内にしてください。"); break; }
    }
    if (!expression) reasons.push("名前の後に空白を入れて式を指定してください。");
    else if (encoder.encode(expression).length > 4096) reasons.push("式はUTF-8で4096バイト以内にしてください。");
    if (reasons.length) errors.push({line:index+1,input,reason:reasons.join("")});
    else entries.push({name,expression});
  }
  return {entries:errors.length ? [] : entries,errors};
}

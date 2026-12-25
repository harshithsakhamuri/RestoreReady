// Each row of a digit is written as bits, 5 dots wide.
const DIGITS = [
  [14, 17, 19, 21, 25, 17, 14],
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 6, 8, 16, 31],
  [30, 1, 1, 14, 1, 1, 30],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 30, 1, 1, 17, 14],
  [6, 8, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 2, 12],
];
const COMMA = [0, 0, 0, 0, 2, 2, 4];

// A number drawn with dots, such as "52,200".
export default function DotNumber({ text }) {
  const dots = [];
  let left = 0;
  for (const character of text) {
    const [rows, width] = character === ',' ? [COMMA, 3] : [DIGITS[character], 5];
    rows.forEach((bits, y) => {
      for (let x = 0; x < width; x += 1) {
        if (bits & (1 << (width - 1 - x))) dots.push([left + x * 10 + 5, y * 10 + 5]);
      }
    });
    left += width * 10 + 8;
  }
  return (
    <svg className="dot-number" viewBox={`0 0 ${left} 70`} role="img" aria-label={text}>
      {dots.map(([x, y]) => (
        <circle key={`${x} ${y}`} cx={x} cy={y} r="4.2" />
      ))}
    </svg>
  );
}

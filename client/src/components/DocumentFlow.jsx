import { findDifferences, hasPassed, sum } from '../differences.js';
import { formatNumber, plural } from '../format.js';
import DotNumber from './DotNumber.jsx';

const SHOWN = 3;
const HEIGHT = 74;
const GAP = 3;

// The largest collections, with the rest added up, so that a big database stays readable.
function bandsOf(collections) {
  const bands = collections
    .filter((row) => row.expected > 0)
    .map(({ name, expected, missing, changed }) => ({
      name,
      expected,
      matching: expected - missing - changed,
    }))
    .sort((a, b) => b.expected - a.expected);
  const rest = bands.slice(SHOWN);
  if (rest.length === 0) return bands;
  const total = (field) => sum(rest.map((band) => band[field]));
  const others = {
    name: plural(rest.length, 'more collection'),
    expected: total('expected'),
    matching: total('matching'),
  };
  return [...bands.slice(0, SHOWN), others];
}

// Left edge: documents in the backup. Right edge: those that came back the same.
function draw(bands, total) {
  let left = 4;
  let right = 44;
  return bands.map(({ expected, matching }) => {
    // Thin bands stay visible.
    const before = Math.max(3, (expected / total) * HEIGHT);
    const after = (before * matching) / expected;
    const path =
      `M0 ${left}C400 ${left} 600 ${right} 1000 ${right}V${right + after}` +
      `C600 ${right + after} 400 ${left + before} 0 ${left + before}Z`;
    left += before + GAP;
    right += before + GAP;
    return path;
  });
}

// How many documents survived the trip. Shows nothing if that was not proven.
export default function DocumentFlow({ report }) {
  const { collections } = report;
  const isProven = hasPassed(report, 'records') || findDifferences(collections).length > 0;
  const bands = bandsOf(collections);
  if (!isProven || bands.length === 0) return null;

  const total = sum(bands.map((band) => band.expected));
  const matching = sum(bands.map((band) => band.matching));
  const paths = draw(bands, total);
  return (
    <div className="flow">
      <DotNumber text={formatNumber(matching)} />
      <p>of {plural(total, 'document')} match</p>
      <svg className="ribbon" viewBox="0 0 1000 140" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="band">
            <stop offset="0" stopColor="#8f9bff" />
            <stop offset="0.45" stopColor="#fff" />
            <stop offset="1" stopColor="#dfe3ff" />
          </linearGradient>
        </defs>
        {paths.map((path, index) => (
          <path key={bands[index].name} className={`band-${index}`} d={path} />
        ))}
        {matching < total && <path className="lost" d="M330 80C420 96 440 118 500 138" />}
      </svg>
      <p className="ends">
        <span>In the backup</span>
        {matching < total && <strong>{formatNumber(total - matching)} lost or changed</strong>}
        <span>Restored and matching</span>
      </p>
      <ul>
        {bands.map((band, index) => (
          <li key={band.name}>
            <span className={`swatch band-${index}`} aria-hidden="true" />
            {band.name}: {formatNumber(band.matching)} of {formatNumber(band.expected)}
          </li>
        ))}
      </ul>
    </div>
  );
}

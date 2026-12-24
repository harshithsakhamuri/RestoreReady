import { formatNumber, plainId } from '../format.js';

const DIFFERENCES = ['missing', 'extra', 'changed'];

function Examples({ kind, ids }) {
  return (
    <details>
      <summary>
        The first {ids.length} {kind} {ids.length === 1 ? 'ID' : 'IDs'}
      </summary>
      <ul>
        {ids.map((id) => (
          <li key={id}>{plainId(id)}</li>
        ))}
      </ul>
    </details>
  );
}

// What was found in each collection. Only IDs, never the contents of a document.
export default function CollectionDetails({ collections }) {
  return (
    <section aria-labelledby="collections-heading">
      <h2 id="collections-heading">Collections</h2>
      <ul className="ledger stacked">
        {collections.map((row) => {
          const found = DIFFERENCES.filter((kind) => row[kind] > 0);
          return (
            <li key={row.name}>
              <h3>{row.name}</h3>
              <p className="quiet">
                {formatNumber(row.expected)} expected, {formatNumber(row.restored)} restored
              </p>
              <p className={found.length > 0 ? 'failed' : 'passed'}>
                {found.length > 0
                  ? found.map((kind) => `${formatNumber(row[kind])} ${kind}`).join(', ')
                  : 'Everything matches'}
              </p>
              {found.map((kind) => (
                <Examples key={kind} kind={kind} ids={row.examples[kind]} />
              ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

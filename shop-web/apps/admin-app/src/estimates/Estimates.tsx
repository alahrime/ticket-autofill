// /estimates ("Saved estimates" in the menu and on the new estimate form; "+ Estimate" opens that form itself): the open estimates, newest first, and a box that narrows them as you
// type (?q= in the URL). An estimate is not in Bill history, so this is where one is found again when the customer
// calls back. The form itself is the desk's: /admin#new-estimate and /admin#estimate=<id>.
import { type EstimateList, type EstimateRow, useListEstimates } from '@shop/api-client';
import { useId } from 'react';
import { errorText, money, phone } from '../lib/format';
import { useQueryState } from '../lib/useQueryState';

const plain = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Whether an estimate has the typed text in its number, name, phone, plate or vehicle; spaces and dashes ignored. */
function matches(e: EstimateRow, typed: string): boolean {
  const q = plain(typed);
  return [e.no, e.name, e.phone, e.plate, e.vehicle].some((v) => plain(v).includes(q));
}

function useEstimates() {
  const [query, setQuery] = useQueryState();
  const typed = query.get('q') ?? '';
  // asked again on every visit, so one made or billed on the desk page a moment ago shows right
  const q = useListEstimates({ query: { staleTime: 0, refetchOnMount: 'always' } });
  const all = (q.data?.data as EstimateList | undefined)?.estimates;
  return { typed, setTyped: (v: string) => setQuery({ q: v }), all, shown: all?.filter((e) => matches(e, typed)), error: q.error };
}

function Row({ e }: { e: EstimateRow }) {
  return (
    <tr>
      <td data-label="Date">{e.date}</td>
      <td data-label="Estimate">
        <a href={`/admin#estimate=${e.id}`} aria-label={`Open estimate ${e.no}`}>
          {e.no}
        </a>
        <a className="print-link" href={`/admin#estimate=${e.id}`} aria-label={`Edit estimate ${e.no}`}>
          Edit
        </a>
        <a className="print-link" href={`/estimates/${e.id}/print`} target="_blank" rel="noopener" aria-label={`Print estimate ${e.no}`}>
          Print
        </a>
      </td>
      <td data-label="Name">
        {e.name}
        <span className="row-phone">{phone(e.phone)}</span>
      </td>
      <td data-label="Vehicle">{e.vehicle}</td>
      <td data-label="Plate">{e.plate}</td>
      <td className="num" data-label="Total">
        {e.total === null ? 'Check its lines' : money(e.total)}
      </td>
    </tr>
  );
}

export function Estimates() {
  const id = useId();
  const { typed, setTyped, all, shown, error } = useEstimates();
  return (
    <>
      <p>Prices given to customers who have not agreed yet. They are not in Bill history or the tax report until you make them a bill.</p>
      <div className="invoice-search">
        <label htmlFor={id}>Find</label>
        <input
          id={id}
          type="search"
          placeholder="Name, phone, plate or number"
          maxLength={80}
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </div>
      {error && !all && (
        <p className="error" role="alert">
          {errorText(error)}
        </p>
      )}
      {!all && !error && <p role="status">Loading…</p>}
      {shown && (
        <>
          <p role="status">
            {!all?.length ? 'No open estimates.' : !shown.length ? 'No estimate matches.' : `${shown.length} open ${shown.length === 1 ? 'estimate' : 'estimates'}`}
          </p>
          {shown.length > 0 && (
            <div className="table-wrap">
              <table className="results estimates" aria-label="Open estimates">
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Estimate</th>
                    <th scope="col">Name</th>
                    <th scope="col">Vehicle</th>
                    <th scope="col">Plate</th>
                    <th scope="col" className="num">
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((e) => (
                    <Row key={e.id} e={e} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}

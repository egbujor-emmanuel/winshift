import { useNight } from '../data/night';
import { PatientChart } from './PatientChart';

/** A chart-paper sheet for each patient the night has reached. Rows appear and change only as the playhead reaches their events. */
export function Patients() {
  const { state } = useNight();
  return (
    <section aria-labelledby="patients-heading" className="mx-auto w-full max-w-[1440px] px-4 min-[900px]:px-8">
      <h2 id="patients-heading" className="mb-3 text-[24px] font-semibold">The patients</h2>
      {state.patients.length === 0 ? (
        <p className="text-[15px] text-slate">No patient has been admitted at this point in the night.</p>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
          {state.patients.map((patient) => (
            <PatientChart key={patient.repo} patient={patient} />
          ))}
        </div>
      )}
    </section>
  );
}

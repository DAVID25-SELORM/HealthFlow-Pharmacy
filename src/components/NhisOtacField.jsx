// Shown beside the Generate button when NHIA says this facility must send the NHIS client's OTAC with every
// CC code request. The server enforces the rule; this only puts the box where staff will see it.
const NhisOtacField = ({ value, onChange }) => (
  <div className="nhis-otac-field">
    <label htmlFor="nhis-client-otac">Client&apos;s four-digit OTAC (NHIA requires it here)</label>
    <input
      id="nhis-client-otac"
      className="form-input"
      value={value}
      inputMode="numeric"
      autoComplete="off"
      maxLength={4}
      placeholder="1234"
      onChange={(event) => onChange(event.target.value.replace(/\D/g, '').slice(0, 4))}
    />
    <small className="patient-meta">Ask the NHIS client for it, then press Generate.</small>
  </div>
)

export default NhisOtacField

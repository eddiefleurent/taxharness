export function FilingOptions() {
  return (
    <div className="filing-options">
      <strong>Check free filing options first</strong>
      <p>TaxHarness helps you review and export. You file elsewhere and enter your information there.</p>
      <div className="filing-links">
        <a href="https://www.irs.gov/e-file-do-your-taxes-for-free" target="_blank" rel="noopener noreferrer">
          Check IRS Free File
        </a>
        <a
          href="https://www.irs.gov/individuals/free-tax-return-preparation-for-qualifying-taxpayers"
          target="_blank"
          rel="noopener noreferrer"
        >
          Find free tax help near you
        </a>
      </div>
      <p>Check the tax year, eligibility and state fees before you start. These links share no return data.</p>
    </div>
  );
}

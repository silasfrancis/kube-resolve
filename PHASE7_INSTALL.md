# Phase 7 (part 1): reliability. Install note

Unzip over the repo. New files only (nothing you may have edited is overwritten):
- `db/migrations/20261108000000_system_errors_and_metrics.sql`: table `system_errors` and five `metrics_*` views
- `workflows/sql/error-record.sql`, `workflows/sql/error-event.sql`
- `workflows/code/20-error-format.js`
- `workflows/specs/07-reliability.md`: **start here**, the build order for the UI
- `docs/failure-behaviour.md`, `docs/recovery.md`

Order: apply the migration (then `select * from metrics_summary_7d;`), then follow `07-reliability.md` steps 2 to 8.

Verified in Claude's sandbox (real Postgres 16, real migrations): the migration applies; the metrics views give the right numbers on sample data
(30 s to notify, 120 s to a human decision, 480 s to resolve, 50% remediation success with dry runs counted apart, 66.7% AI failure rate);
`error-record.sql` writes once per execution, links an incident only when it exists, and writes the timeline event; `error-event.sql` works for known and unknown incidents;
the app role cannot write to the views; `20-error-format.js` runs on the documented Error Trigger shapes and redacts and escapes the message.
**Not verified:** anything inside n8n (the spec says which first-run checks to report), and the `tests/sql/run.sh` suite was not re-run with the new migration (it should still pass: nothing existing changed).
No new unit or SQL tests were added (testing rule). Nothing was run against your VM.

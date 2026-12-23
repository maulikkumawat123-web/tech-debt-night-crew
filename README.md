# Tech Debt Night Crew

A small team of Omega agents that fixes SonarQube issues while you sleep.
Built with Tirion for the WeMakeDevs Night Shift hackathon.

## What it does
- **Scout** reads open issues from the public SonarQube Cloud API.
- **Fixer** asks Gemini (through an Omega model provider) for the full corrected file.
- **Tester** runs the test suite and only keeps a fix when the tests pass.
- **Reporter** writes `report.md` with what was fixed.

Each fix is a local commit on the `night-shift` branch. The crew never pushes.

## Safety
- Edits only `demo-app/src/*.js`; the path is checked with a regex.
- Output must pass `node --check`, size checks and the real test suite.
- Starts only on a clean git tree and branch `night-shift`.
- The API key comes only from `GEMINI_API_KEY`, is redacted in logs and is removed from the test environment.

## Crash recovery
State is saved to `crew/checkpoint.json` after every step. Kill the process and run it again:
it logs `Resuming from checkpoint: X committed, Y failed, Z pending` and continues.
Failed issues are retried up to 3 times, 30 minutes apart, with the previous test failure in the prompt.

## Run it
    cd crew
    npm install
    $env:GEMINI_API_KEY = "<your key>"   # PowerShell
    node src/index.js --hours 6

Flags: `--once` (one pass), `--selftest-tester` (run the tester only).

## Honest notes
- Some fixes are rejected by the tests because the model changed behaviour; the crew restores the file and retries.
- `demo-app/` is intentionally full of code smells.
- The 6 hour unattended run (see runs/run-2026-12-22T11-10-38-270Z.txt) was done before the final SonarQube cleanup commits. Issue AaKZi1PNOd6xvA3GCZ24 was skipped by the crew ("cannot fix safely without changing behaviour") and fixed manually with Tirion, along with the PATH and parseFloat issues in crew/src.

  
## Tools
Tirion (coding agent), Omega (agent framework), SonarQube Cloud, Gemini API.

## License
MIT

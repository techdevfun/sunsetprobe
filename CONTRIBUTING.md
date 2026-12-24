# Contributing

Thanks for looking. sunsetprobe is small on purpose: zero runtime
dependencies, Node 20+, TypeScript strict.

## Local setup

```bash
git clone https://github.com/techdevfun/sunsetprobe.git
cd sunsetprobe
npm ci --ignore-scripts
npm test
npm run lint
npm run preflight
```

## Ground rules

- Every verdict needs evidence in the finding message: a header, a status, a
  date, a baseline value. No verdicts from vibes.
- Header parsers must be total: malformed input is flagged, never thrown.
- Secrets never printed: config header values go to that API only, and tests
  must keep proving it.
- Examples are executable documentation: if you change output wording, run
  the examples and update the README and demo transcript.
- Keep the honest limit honest: sunsetprobe surfaces signals; it does not
  predict unannounced shutdowns. Do not add copy that claims otherwise.

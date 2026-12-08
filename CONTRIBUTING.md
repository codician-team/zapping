# Contributing to Zapping

Thank you for helping. Zapping is a keyless, hash-only ecash mint for Bitcoin. It is early, and the most valuable contributions are the ones that find what is wrong.

## Most wanted

- **Cryptographic review.** The break analysis (whitepaper section 3), the migration rule (section 9), the spend statement (section 5) and the federation guardrails (section 11). If you work on Cashu, Fedimint or proof systems, we would especially like your view.
- **Bugs in the mint or the wallet.** Anything that lets value be created, a note be spent twice, a condition be bypassed, or the auditor be fooled.
- **Zero-knowledge proofs.** The prover is being built in Rust, hash-only. Constraint review is welcome.
- **Accessibility and phone layout** of the site and the app.

## How to work on it

```bash
npm install
npm test          # unit tests for the rules in site/js/core.js
npm run dev       # a local mint and site at http://localhost:8787
npm run e2e       # end-to-end tests against the local mint
```

- `site/js/core.js` is shared by the wallet, the auditor and the mint. A change there changes the rules for all three; add a test in `tests/core.test.js`.
- Mint changes go in `worker/index.js`; add an end-to-end check in `tests/mint.e2e.js`.
- The whitepaper is `WHITEPAPER_IDEA.md`. Rebuild the PDF and the web page with `npm run build`.

## Pull requests

- One change per pull request, with a short description of what it does and why.
- Tests pass: `npm test` and `npm run e2e`.
- Write for people who will read it later: plain words, no unexplained jargon.
- By contributing you agree that your contribution is licensed under the MIT licence.

## Security issues

Do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).

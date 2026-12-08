# Security

## Scope

Zapping currently runs on **test notes with no value**, and no real bitcoin is held. Even so, we treat any of these as security bugs:

- creating value without a deposit or a valid spend;
- spending a note twice, or spending a note you do not own;
- bypassing a spending condition (hash lock, owner lock, time lock);
- making the public auditor accept a history that is wrong;
- leaking secrets from a wallet, or making the site load third-party code;
- soundness or zero-knowledge flaws in the spend proof, once it lands.

Weaknesses in the design itself (the whitepaper) are in scope too.

## Reporting

Please report privately, using GitHub's **Report a vulnerability** button on this repository's **Security** tab. Do not open a public issue.

Include what you found, how to reproduce it, and what an attacker could gain. We will acknowledge the report, keep you informed, and credit you when the fix is published unless you prefer otherwise.

## What this is not

Zapping is not audited and must not be used with real money. The bitcoin a mint holds stays under elliptic-curve keys until Bitcoin itself upgrades; that is a stated limit of the design, not a bug.

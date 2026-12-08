# Zapping: Everyday Use Cases

Plain-language examples of what a keyless ecash mint is for. The mint and wallet are live at zapp.ing on test notes; real bitcoin and private spending are being added. A mint here is run by a small group of operators, called guardians, who must agree before anything happens. Together they hold the real bitcoin, so this is for pocket money, not savings.

## 1. Tipping a streamer

You're watching a stream and want to send $2. You tap "zap" in your wallet and the streamer gets it right away. No card, no account, and nobody can see that it was you.

**What keyless adds:** nobody can secretly print fake tokens, even if the cryptography behind today's ecash is broken. It does not protect against the guardians themselves; if most of them collude, they can take the money.

## 2. Buying a coffee

You keep $20 in a phone wallet. At the counter you scan a code and pay. The café sees the money arrive, not who you are or what else you bought that week.

**What keyless adds:** the café, or anyone, can look up how many tokens the mint has issued. That shows what the mint owes, not whether it holds enough bitcoin to cover it.

## 3. Paying a friend back

A friend covered your lunch. They show you a code, you send your share, done. No bank details and no waiting until Monday.

**What keyless adds:** your friend's wallet creates the receiving token itself, so the payment is final the moment the mint records it.

## 4. A club or market with its own mint

A sports club, school fair or local market sets up a small mint, run by several organisers together, so members can pay each other and the stalls.

**What keyless adds:** any member can count how many tokens exist. The organisers can't quietly create extra without it showing in the public count, and no single organiser controls the mint alone.

## 5. A deposit you get back

You want to message a busy person or report a bug to a software project. You attach a small deposit, like $0.50. If your message is genuine, the deposit returns to you automatically. If it's spam, it goes to a charity. The person you contacted never profits from keeping it.

**What keyless adds:** the deposit is locked with hashes only, so there are no keys for a future computer to break. The secrets that unlock it still have to be kept safe.

## What you'd notice as a user

- The app looks and works like today's ecash wallets.
- A payment may take a moment longer, because your phone builds a proof. How long is still to be measured.
- Your wallet keeps a copy of the mint's public token list up to date in the background, which uses some data.
- You can look up the mint's total supply whenever you like.
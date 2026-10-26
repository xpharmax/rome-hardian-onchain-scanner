# RomeFlow

RomeFlow is a read-only analytics dashboard for the Rome Hadrian testnet. It includes a block explorer, transaction inspector, and Wallet Intelligence grader.

## Wallet Intelligence

Paste any EVM address to calculate an observed activity score from real Hadrian RPC responses. The score explains five signals:

- transaction activity — 25 points
- active days and consistency — 25 points
- contract diversity — 20 points
- interaction complexity — 20 points
- recent activity — 10 points

A repetition penalty of up to 10 points applies when one contract and method account for at least 80% of 10 or more observed actions.

## Coverage limitation

Hadrian's public RPC exposes standard block, transaction, receipt, code, and log reads, but it does not expose an indexed method for retrieving every historical transaction for one address. The grader therefore scans the latest 750 block numbers and reports the exact range and number of blocks the RPC returned.

The displayed result is deliberately called an observed score. It is not a lifetime wallet score, airdrop prediction, identity check, or financial advice. A future lifetime version should use a durable indexer that continuously stores normalized Hadrian blocks and transactions.

## Run locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Verify

```bash
npm run lint
npm run build
```

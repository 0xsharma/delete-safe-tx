# Gnosis Safe Transaction Deleter

Delete queued (but not executed) multi-signature transactions from Gnosis Safe. Useful for removing stuck or unwanted pending transactions.

## Setup

```bash
npm install
cp env.example .env
```

## Usage

1. Edit `.env` with your Safe transaction details:
   - `SAFE_TX_HASH`: The transaction hash to delete
   - `SAFE_ADDRESS`: Your Safe contract address
   - `CHAIN_ID`: Network ID (1 for mainnet, 137 for Polygon)
   - `PRIVATE_KEY`: Your private key (or use Ledger with `USE_LEDGER=true`)

2. Run the script:

```bash
npm run dev
```

**Note**: Only the proposer or delegate who created the transaction can delete it.

import { ethers } from 'ethers';
import axios from 'axios';
import * as dotenv from 'dotenv';
import TransportNodeHid from '@ledgerhq/hw-transport-node-hid';
import Eth from '@ledgerhq/hw-app-eth';

dotenv.config();

interface DeleteRequest {
    safeTxHash: string;
    totp: number;
}

interface EIP712Domain {
    name: string;
    version: string;
    chainId: number;
    verifyingContract: string;
}

class SafeTransactionDeleter {
    private readonly privateKey: string;
    private readonly safeAddress: string;
    private readonly chainId: number;
    private readonly txServiceUrl: string;
    private readonly useLedger: boolean;
    private readonly derivationPath: string;

    constructor() {
        this.privateKey = process.env.PRIVATE_KEY || '';
        this.safeAddress = process.env.SAFE_ADDRESS || '';
        this.chainId = parseInt(process.env.CHAIN_ID || '1');
        this.txServiceUrl = process.env.TX_SERVICE_URL || 'https://safe-transaction-mainnet.safe.global';
        this.useLedger = process.env.USE_LEDGER === 'true';
        this.derivationPath = process.env.LEDGER_DERIVATION_PATH || "44'/60'/0'/0/0";

        this.validateConfiguration();
    }

    private validateConfiguration(): void {
        if (this.useLedger) {
            if (!this.safeAddress) {
                throw new Error('Missing required environment variable: SAFE_ADDRESS');
            }
        } else {
            if (!this.privateKey || !this.safeAddress) {
                throw new Error('Missing required environment variables: PRIVATE_KEY and SAFE_ADDRESS');
            }
        }
    }

    /**
     * Calculate TOTP with T0=0 and Tx=3600
     * TOTP = floor(Unix UTC epoch time / 3600)
     */
    private calculateTOTP(): number {
        const currentTime = Math.floor(Date.now() / 1000);
        return Math.floor(currentTime / 3600);
    }

    /**
     * Create EIP-712 domain for the delete request
     */
    private createEIP712Domain(): EIP712Domain {
        return {
            name: 'Safe Transaction Service',
            version: '1.0',
            chainId: this.chainId,
            verifyingContract: this.safeAddress,
        };
    }

    /**
     * Create EIP-712 types for the delete request
     */
    private createEIP712Types(): Record<string, Array<{ name: string; type: string }>> {
        return {
            DeleteRequest: [
                { name: 'safeTxHash', type: 'bytes32' },
                { name: 'totp', type: 'uint256' },
            ],
        };
    }

    /**
     * Sign EIP-712 data using Ledger hardware wallet
     */
    private async signWithLedger(safeTxHash: string, totp: number): Promise<string> {
        let transport: any = null;

        try {
            console.log('\nConnecting to Ledger device...');
            transport = await TransportNodeHid.create();
            const eth = new Eth(transport);

            const { address: ledgerAddress } = await eth.getAddress(this.derivationPath, false, true);
            console.log(`Ledger address (m/${this.derivationPath}): ${ledgerAddress}`);

            const domain = this.createEIP712Domain();
            const types = this.createEIP712Types();
            const message: DeleteRequest = { safeTxHash, totp };

            const eip712Message = {
                domain: {
                    name: domain.name,
                    version: domain.version,
                    chainId: domain.chainId,
                    verifyingContract: domain.verifyingContract,
                },
                types: {
                    EIP712Domain: [
                        { name: 'name', type: 'string' },
                        { name: 'version', type: 'string' },
                        { name: 'chainId', type: 'uint256' },
                        { name: 'verifyingContract', type: 'address' },
                    ],
                    DeleteRequest: types.DeleteRequest,
                },
                primaryType: 'DeleteRequest',
                message: {
                    safeTxHash: message.safeTxHash,
                    totp: message.totp.toString(),
                },
            };

            console.log('Signing with Ledger... (Please confirm on your device)');
            const signature = await eth.signEIP712Message(this.derivationPath, eip712Message);

            const fullSignature = `0x${signature.r}${signature.s}${signature.v.toString(16).padStart(2, '0')}`;
            console.log(`Signature: ${fullSignature}`);

            const recoveredAddr = ethers.verifyTypedData(domain, types, message, fullSignature);
            console.log(`Recovered signer address: ${recoveredAddr}`);

            if (recoveredAddr.toLowerCase() === ledgerAddress.toLowerCase()) {
                console.log('✅ Signature verified successfully!');
            } else {
                console.error('\n❌ ERROR: Signature verification failed!');
                console.error(`   Ledger address:    ${ledgerAddress}`);
                console.error(`   Recovered address: ${recoveredAddr}`);
                throw new Error('Signature verification failed');
            }

            return fullSignature;

        } catch (error) {
            console.error('Failed to sign with Ledger:', error);

            if (error instanceof Error) {
                if (error.message.includes('0x6985')) {
                    throw new Error('Transaction rejected by user on Ledger device');
                } else if (error.message.includes('cannot open device')) {
                    throw new Error('Ledger device not found. Please connect your Ledger and open the Ethereum app.');
                }
            }

            throw new Error('Ledger signing failed');
        } finally {
            if (transport) {
                try {
                    await transport.close();
                    console.log('Ledger connection closed');
                } catch (error) {
                    console.warn('Warning: Failed to close Ledger connection:', error);
                }
            }
        }
    }

    /**
     * Sign EIP-712 data using private key
     */
    private async signWithPrivateKey(safeTxHash: string, totp: number): Promise<string> {
        const wallet = new ethers.Wallet(this.privateKey);
        const domain = this.createEIP712Domain();
        const types = this.createEIP712Types();
        const message: DeleteRequest = { safeTxHash, totp };

        return await wallet.signTypedData(domain, types, message);
    }

    /**
     * Sign the delete request using either Ledger or private key
     */
    private async signDeleteRequest(safeTxHash: string, totp: number): Promise<string> {
        return this.useLedger
            ? await this.signWithLedger(safeTxHash, totp)
            : await this.signWithPrivateKey(safeTxHash, totp);
    }

    /**
     * Delete a transaction from the Safe backend
     */
    async deleteTransaction(safeTxHash: string): Promise<void> {
        try {
            console.log(`Attempting to delete transaction: ${safeTxHash}`);

            const totp = this.calculateTOTP();
            console.log(`TOTP: ${totp}`);

            const signature = await this.signDeleteRequest(safeTxHash, totp);
            console.log(`Signature: ${signature}`);

            const requestBody = {
                signature,
                totp: totp.toString(),
            };

            const url = `${this.txServiceUrl}/${safeTxHash}/`;

            console.log(`Making DELETE request to: ${url}`);
            console.log(`Request body:`, JSON.stringify(requestBody, null, 2));

            const response = await axios.delete(url, {
                data: requestBody,
                headers: {
                    'Content-Type': 'application/json',
                },
            });

            console.log('Transaction deleted successfully!');
            console.log('Response:', response.data);

        } catch (error) {
            if (axios.isAxiosError(error)) {
                console.error('Error deleting transaction:');
                console.error('Status:', error.response?.status);
                console.error('Response:', error.response?.data);
                console.error('Headers:', error.response?.headers);
            } else {
                console.error('Unexpected error:', error);
            }
            throw error;
        }
    }
}

async function main(): Promise<void> {
    try {
        const safeTxHash = process.env.SAFE_TX_HASH;

        if (!safeTxHash) {
            console.error('SAFE_TX_HASH environment variable is required');
            process.exit(1);
        }

        const deleter = new SafeTransactionDeleter();
        await deleter.deleteTransaction(safeTxHash);

    } catch (error) {
        console.error('Failed to delete transaction:', error);
        process.exit(1);
    }
}

if (require.main === module) {
    main();
}

export { SafeTransactionDeleter };

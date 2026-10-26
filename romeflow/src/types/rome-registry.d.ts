declare module "@rome-protocol/registry" {
  export type RomeChain = {
    chainId: number;
    name: string;
    network: string;
    rpcUrl: string;
    explorerUrl: string;
  };

  export function getChain(chainId: number): RomeChain | null;
}

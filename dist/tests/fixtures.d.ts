export declare const GIT_REMOTE = "https://github.com/m-weida/pi-config-sync.git";
export declare const GIT_SPEC = "git:https://github.com/m-weida/pi-config-sync.git";
export interface AgentFixture {
    agentDir: string;
    remoteDir: string;
}
/** Create an initialized fixture, amortizing Git setup per settings shape. */
export declare function createBareAgent(base: string, settings: Record<string, unknown>): Promise<AgentFixture>;
/**
 * Copy a fully configured agent and its committed bare remote. The copied
 * repository is independent of the template and points at the copied remote.
 */
export declare function createConfiguredAgent(base: string, settings?: Record<string, unknown>): Promise<AgentFixture>;
/** Copy the matching pi extension clone into an agent without spawning Git. */
export declare function addExtensionClone(agentDir: string): Promise<string>;
//# sourceMappingURL=fixtures.d.ts.map
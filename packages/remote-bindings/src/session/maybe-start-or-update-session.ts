import assert from "node:assert";
import { getBindingLocalSupport } from "@cloudflare/workers-utils";
import { startRemoteProxySession } from "./start-remote-proxy-session";
import type { RemoteBindingsLogger } from "../logger";
import type { RemoteProxySession } from "./start-remote-proxy-session";
import type {
	AsyncHook,
	Binding,
	CfAccount,
	Config,
} from "@cloudflare/workers-utils";

export * from "./start-remote-proxy-session";

export function pickRemoteBindings(
	bindings: Record<string, Binding>
): Record<string, Binding> {
	return Object.fromEntries(
		Object.entries(bindings ?? {}).filter(([, binding]) => {
			if (
				getBindingLocalSupport(binding.type) ===
				"DO-NOT-USE-this-resource-will-never-have-a-local-simulator"
			) {
				return true;
			}
			return "remote" in binding && binding["remote"];
		})
	);
}

export type RemoteProxyWorker = {
	/** The name of the worker */
	name?: string;
	/** The Worker's bindings */
	bindings: Record<string, Binding>;
	/** If running in a non-public compliance region, set this here. */
	complianceRegion?: Config["compliance_region"];
	/** Id of the account owning the worker */
	accountId?: Config["account_id"];
};

export interface MaybeStartOrUpdateRemoteProxySessionOptions {
	auth?: AsyncHook<CfAccount>;
	logger?: RemoteBindingsLogger;
}

/**
 * Utility for potentially starting or updating a remote proxy session.
 *
 * @param worker the normalized target worker and its bindings
 * @param preExistingRemoteProxySessionData the optional data of a pre-existing remote proxy session if there was one, this
 *                                          argument can be omitted or set to null if there is no pre-existing remote proxy session
 * @param auth the authentication information for establishing the remote proxy connection
 * @returns null if no existing remote proxy session was provided and one should not be created (because the worker is not
 *          defining any remote bindings), the data associated to the created/updated remote proxy session otherwise.
 */
export async function maybeStartOrUpdateRemoteProxySession(
	worker: RemoteProxyWorker,
	preExistingRemoteProxySessionData?: {
		session: RemoteProxySession;
		remoteBindings: Record<string, Binding>;
		auth?: AsyncHook<CfAccount> | undefined;
	} | null,
	options: MaybeStartOrUpdateRemoteProxySessionOptions = {}
): Promise<{
	session: RemoteProxySession;
	remoteBindings: Record<string, Binding>;
	auth?: AsyncHook<CfAccount> | undefined;
} | null> {
	const { auth, logger } = options;
	const remoteBindings = pickRemoteBindings(worker.bindings);

	const authSameAsBefore = deepStrictEqual(
		auth,
		preExistingRemoteProxySessionData?.auth
	);

	let remoteProxySession = preExistingRemoteProxySessionData?.session;

	if (!authSameAsBefore) {
		// The auth values have changed so we do need to restart a new remote proxy session

		if (preExistingRemoteProxySessionData?.session) {
			await preExistingRemoteProxySessionData.session.dispose();
		}

		remoteProxySession = await startRemoteProxySession(remoteBindings, {
			workerName: worker.name,
			complianceRegion: worker.complianceRegion,
			accountId: worker.accountId,
			auth,
			logger,
		});
	} else {
		// The auth values haven't changed so we can reuse the pre-existing session

		const remoteBindingsAreSameAsBefore = deepStrictEqual(
			remoteBindings,
			preExistingRemoteProxySessionData?.remoteBindings
		);

		// We only want to perform updates on the remote proxy session if the session's remote bindings have changed
		if (!remoteBindingsAreSameAsBefore) {
			if (!remoteProxySession) {
				if (Object.keys(remoteBindings).length > 0) {
					remoteProxySession = await startRemoteProxySession(remoteBindings, {
						workerName: worker.name,
						complianceRegion: worker.complianceRegion,
						accountId: worker.accountId,
						auth,
						logger,
					});
				}
			} else {
				// Note: we always call updateBindings even when there are zero remote bindings, in these
				//       cases we could terminate the remote session if we wanted, that's probably
				//       something to consider down the line
				await remoteProxySession.updateBindings(remoteBindings);
			}
		}
	}

	await remoteProxySession?.ready;
	if (!remoteProxySession) {
		return null;
	}
	return {
		session: remoteProxySession,
		remoteBindings,
		auth,
	};
}

function deepStrictEqual(source: unknown, target: unknown): boolean {
	try {
		assert.deepStrictEqual(source, target);
		return true;
	} catch {
		return false;
	}
}

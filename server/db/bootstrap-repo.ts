import {createSession, createUser, hasAnyUsers} from './auth-repo.ts';
import {withImmediateTransaction} from './connection.ts';
import {
  createGowaConnection,
  defaultConnectionNameForUrl,
  listGowaConnections,
} from './gateway-registry-repo.ts';

export function initializeFirstAdmin(input: {
  username: string;
  displayName: string;
  password: string;
  passwordHashOverride: string;
  gowaUrl?: string;
  gowaName?: string;
  gowaUsername: string;
  gowaPassword?: string;
}) {
  return withImmediateTransaction(() => {
    if (hasAnyUsers()) return null;

    const user = createUser({
      username: input.username,
      display_name: input.displayName,
      role: 'admin',
      password: input.password,
      passwordHashOverride: input.passwordHashOverride,
    });
    // Phase 2 (multi-gateway): a fresh install creates a gateway
    // CONNECTION in the registry (not single-gateway settings). The
    // name defaults to the URL hostname.
    if (input.gowaUrl) {
      if (listGowaConnections().length === 0) {
        createGowaConnection({
          name: input.gowaName?.trim() || defaultConnectionNameForUrl(input.gowaUrl),
          url: input.gowaUrl,
          username: input.gowaUsername,
          password: input.gowaPassword,
        });
      }
    }
    return {token: createSession(user.id), user};
  });
}

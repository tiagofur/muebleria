import { useEffect, useMemo, useRef } from 'react';
import type { FurniturePreviewSource } from '@granete/ui';
import type { GraneteApiClient } from '@granete/storage';

/**
 * #454: the server draws the furnitures whose recipe this workshop does not
 * have. One source per session scope: renewing the token must not empty the
 * views that are already open.
 */
export function useApiFurniturePreviewSource(
  client: Pick<GraneteApiClient, 'resolveFurniturePreviews'>,
  authToken: string | null,
  sessionScope: string,
): FurniturePreviewSource | undefined {
  const token = useRef(authToken);
  useEffect(() => { token.current = authToken; }, [authToken]);
  const signedIn = authToken !== null;
  return useMemo(() => {
    if (!signedIn) return undefined;
    // `sessionScope` is what makes this source another one.
    const scope = sessionScope;
    return async (items, signal) => {
      if (!token.current) throw new Error(`no session for ${scope}`);
      return (await client.resolveFurniturePreviews(token.current, { items: [...items] }, signal)).items;
    };
  }, [client, signedIn, sessionScope]);
}

import { useEffect } from 'react';
import { type Me, useGetMe } from '@shop/api-client';

/** The signed-in caller's shop name (from /api/me, asked once per page load); '' until it answers. */
export function useShopName(): string {
  const { data } = useGetMe({ query: { staleTime: Infinity, gcTime: Infinity } });
  const me = data?.status === 200 ? (data.data as Me | undefined) : undefined;
  const name = me?.shop?.name;
  return typeof name === 'string' ? name : '';
}

/** Sets the tab's title while the page is shown, ending with the shop's name once that is known. */
export function useDocumentTitle(title: string): void {
  const shop = useShopName();
  useEffect(() => {
    document.title = shop ? `${title} - Shop admin · ${shop}` : `${title} - Shop admin`;
  }, [title, shop]);
}

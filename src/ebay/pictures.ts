import { isEbayPictureHost } from "./hosts";

// A listing's main picture for the Listings page. The app fetches it from eBay's picture host and serves it
// itself, so the dashboard's CSP stays 'self' only. It's a public image, not an eBay API call: no token is sent.

const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_BYTES = 3_000_000;

/** The picture's bytes and type, or null if the address isn't an https eBay picture or the fetch fails. */
export async function fetchListingPicture(address: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !isEbayPictureHost(url.hostname)) return null;
  try {
    // No redirects: a redirect could lead off eBay's picture hosts.
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
    const type = (res.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
    if (!res.ok || !TYPES.has(type)) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.byteLength && bytes.byteLength <= MAX_BYTES ? { bytes, type } : null;
  } catch {
    return null;
  }
}

/**
 * A listing's photo addresses from GetItem (PictureDetails.PictureURL), in order, main photo first. An address
 * that isn't https on eBay's picture hosts is kept, so the caller can refuse rather than drop it silently.
 */
export function pictureUrls(item: any): string[] {
  return [item?.PictureDetails?.PictureURL ?? []].flat().map((u: unknown) => String(u ?? "").trim()).filter(Boolean);
}

/** True for an https address on eBay's picture hosts: the only photo addresses the app fetches or sends back. */
export function isEbayPictureUrl(address: string): boolean {
  try {
    const url = new URL(address);
    return url.protocol === "https:" && isEbayPictureHost(url.hostname);
  } catch {
    return false;
  }
}

/**
 * The largest JPEG eBay keeps of a photo, for editing: GetItem can give a smaller size than eBay holds.
 * eBay serves each size at its own address, as s-l<long side> (images/g/...) or $_<size code> (older addresses,
 * $_57 being the largest). Anything else is returned as it is.
 */
export function largestPicture(address: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return address;
  }
  const path = url.pathname.replace(/\/s-l\d+\.(jpg|jpeg|png|webp)$/i, "/s-l1600.jpg").replace(/\/\$_\d+\.(jpg|jpeg|png|webp)$/i, () => "/$_57.JPG");
  if (path === url.pathname) return address;
  url.pathname = path;
  return url.toString();
}

/**
 * A live listing's photo for "Edit photos" (src/listingphotos.ts): the largest size first, then the address
 * GetItem gave. Through fetchListingPicture, so only eBay's picture hosts, over https, with no redirects.
 */
export async function fetchPictureForEdit(address: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  const big = largestPicture(address);
  return (big !== address ? await fetchListingPicture(big) : null) ?? (await fetchListingPicture(address));
}

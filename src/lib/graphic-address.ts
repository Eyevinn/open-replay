/**
 * The addresses a graphic may have, and the page its layer renders.
 *
 * Both are Open Live's (MIT, Eyevinn Technology AB), so that the two products accept and show the same graphics: the address rule of
 * `src/lib/url-validation.ts` (`graphicUrl`, `httpUrlOnly`) with the 512 KB cap of `src/routes/graphics.ts`, and the raster wrapper page of
 * `src/lib/graphic-render-url.ts` (Eyevinn/open-live#760).
 *
 * As there, DNS names are not resolved: this closes the IP-literal route, not a public name that points at a private address.
 */
import { BLOCKED_HOSTNAMES, isPrivateHost } from './url-guard.js';

/** The longest address, in characters, and so the largest `data:` image. */
export const MAX_GRAPHIC_ADDRESS = 524_288;

const ALLOWED_DATA_MIME = /^data:image\/(png|jpeg|gif|webp)[;,]/i;
const RASTER_PATH_EXT = /\.(png|jpe?g|gif|webp)$/i;

/** Why the address is refused, or null when it is accepted. */
export function graphicAddressError(address: string): string | null {
  if (address.length > MAX_GRAPHIC_ADDRESS) return 'The address is too long: a data: image can be at most 512 KB.';
  if (address.startsWith('data:')) {
    return ALLOWED_DATA_MIME.test(address) ? null : 'Only PNG, JPEG, GIF and WebP data: images are accepted. An HTML graphic needs an http(s) address.';
  }
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    return 'The address is not a valid URL.';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'The address must be an http or https address, or a data: image.';
  if (!parsed.hostname) return 'The address must name a host.';
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (BLOCKED_HOSTNAMES.has(host) || isPrivateHost(host)) return 'localhost and private, loopback and link-local addresses are refused.';
  return null;
}

/** True for a raster image: an allowed `data:` image, or an http(s) address whose path ends in .png/.jpg/.jpeg/.gif/.webp. */
export function isRasterGraphic(address: string): boolean {
  if (ALLOWED_DATA_MIME.test(address)) return true;
  try {
    const parsed = new URL(address);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && RASTER_PATH_EXT.test(parsed.pathname);
  } catch {
    return false;
  }
}

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A transparent page with the image at its native size, centred, scaled down to fit when larger than the program; hidden until it has loaded. */
function rasterWrapperHtml(address: string, width: number, height: number): string {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>'
    + 'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}'
    + 'img{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);max-width:none;max-height:none;visibility:hidden}'
    + `</style></head><body><img src="${escapeAttribute(address)}" alt="">`
    + '<script>(function(){'
    + `var W=${width},H=${height},i=document.images[0];`
    + 'function f(){var nw=i.naturalWidth,nh=i.naturalHeight;if(!nw||!nh)return;'
    + 'var s=Math.min(1,W/nw,H/nh);'
    + "i.style.width=(nw*s/W*100)+'vw';i.style.height=(nh*s/H*100)+'vh';"
    + "i.style.visibility='visible'}"
    + "if(i.complete)f();else i.addEventListener('load',f)"
    + '})();</script></body></html>';
}

/**
 * What the browser of a layer is given. A raster image opened as it is would get Chromium's opaque image viewer and hide the program, so it
 * goes in a transparent wrapper page; an HTML graphic is passed on unchanged.
 */
export function graphicRenderAddress(address: string, width: number, height: number): string {
  if (!isRasterGraphic(address)) return address;
  return `data:text/html;charset=utf-8;base64,${Buffer.from(rasterWrapperHtml(address, width, height), 'utf8').toString('base64')}`;
}

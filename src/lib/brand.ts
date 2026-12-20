import { supabaseUrl } from '../supabase'

/** Логотип європейського робочого простору: серце з потиску рук (червона й темно-червона половини). */
const BRIGHT = 'M532 380C500 352 462 342 428 344C352 348 294 408 292 482C291 528 318 572 352 600L525 700C548 716 584 712 604 690C628 694 652 676 656 652C682 656 704 634 702 608C722 600 732 580 716 562L612 458Z'
const DARK = 'M560 372C604 342 664 336 712 360C760 386 790 432 786 490C784 526 764 560 744 584C732 598 712 596 700 584L548 430L486 484C474 494 452 490 449 470C447 459 452 450 460 444Z'
const FINGER = 'M426 562L392 597C383 606 368 605 360 596C352 587 353 573 361 565L396 530C405 521 420 521 428 530C436 539 435 553 426 562Z'
const fingers = (attrs: string) => [0, 1, 2, 3].map(i => `<path ${attrs} transform="translate(${42 * i} ${38 * i})" d="${FINGER}"/>`).join('')
const HEART = (viewBox: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">` +
  // Білі проміжки між руками — обводка, обрізана по силуету, щоб на темному фоні не було білого контуру
  `<defs><clipPath id="h"><path d="${BRIGHT}"/><path d="${DARK}"/>${fingers('')}</clipPath></defs>` +
  '<g clip-path="url(#h)" stroke="#fff" stroke-width="9" stroke-linejoin="round" stroke-linecap="round" paint-order="stroke">' +
  `<path fill="#ed1c1c" stroke="none" d="${BRIGHT}"/>` +
  '<path fill="none" d="M608 552L668 610M567 592L626 650"/>' +
  `<path fill="#b80000" d="${DARK}"/>` +
  fingers('fill="#b80000"') +
  '</g></svg>'

/** Логотип українського робочого простору: синьо-жовте серце з «пазлами» на стику половин. */
const UA_HEART = (viewBox: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">` +
  '<path fill="#f7d21e" d="M480 320C440 268 390 255 340 258C240 265 170 335 172 420C174 520 260 600 340 660C400 705 450 725 480 745C510 725 560 705 620 660C700 600 788 520 790 420C792 335 720 265 620 258C570 255 520 268 480 320Z"/>' +
  '<path fill="#264dbf" d="M480 320C440 268 390 255 340 258C240 265 170 335 172 420C174 520 260 600 340 660C400 705 450 725 480 745L480 665A40 40 0 0 0 480 585L480 550A40 40 0 0 0 480 470L480 435A40 40 0 0 0 480 355Z"/>' +
  '</svg>'

const dataUri = (svg: string) => 'data:image/svg+xml,' + encodeURIComponent(svg)

/** Простір визначаємо за проєктом Supabase: європейський — серце з потиску рук, український — синьо-жовте серце. */
export const isEU = supabaseUrl.includes('ghcctkjaruwigwozimym')
export const brandLogo = dataUri(isEU ? HEART('282 334 516 420') : UA_HEART('160 245 640 510'))
const brandFavicon = dataUri(isEU ? HEART('280 284 520 520') : UA_HEART('160 240 640 640'))

/** Підміняє фавікон з index.html на логотип простору. */
export function applyFavicon() {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'icon' }))
  link.type = 'image/svg+xml'
  link.href = brandFavicon
}

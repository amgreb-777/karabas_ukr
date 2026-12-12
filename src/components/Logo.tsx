import { brandLogo } from '../lib/brand'

/** Логотип робочого простору в шапці й на сторінці входу. */
export default function Logo() {
  return <img className="logo logo-img" src={brandLogo} alt="" aria-hidden="true" />
}

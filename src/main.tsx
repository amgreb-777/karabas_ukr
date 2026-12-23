import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import UpdateBanner from './components/UpdateBanner'
import './styles.css'
import './neon.css'
import NeonDefs from './components/NeonDefs'
import { applyFavicon } from './lib/brand'

applyFavicon()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <NeonDefs />
    <UpdateBanner />
    <App />
  </React.StrictMode>,
)

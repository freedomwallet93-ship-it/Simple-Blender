/**
 * main.tsx — entry point.
 *
 * Installs the global window.StudioAPI BEFORE React mounts so headless
 * agents can grab it as soon as the page loads.
 */

import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { installStudioAPI } from './engine/StudioAPI'
import './styles.css'

installStudioAPI()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

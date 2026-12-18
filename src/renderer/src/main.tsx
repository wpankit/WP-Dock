import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

// Lets the stylesheet adjust for the Windows title bar (macOS draws its window buttons over the sidebar).
document.documentElement.classList.add(`platform-${window.wpdock.platform}`)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

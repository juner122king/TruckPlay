import '@fontsource-variable/instrument-sans'
import '@fontsource-variable/inter'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './cluster-page.css'
import './cluster.css'
import { ClusterApp } from './ClusterApp'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ClusterApp />
  </StrictMode>,
)

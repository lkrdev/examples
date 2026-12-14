import { createRoot } from 'react-dom/client'
import { App } from './App'

const rootEl =
  document.getElementById('root') ??
  document.body.appendChild(document.createElement('div'))

createRoot(rootEl).render(<App />)

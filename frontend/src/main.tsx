import React from 'react'
import ReactDOM from 'react-dom/client'
import 'material-symbols/sharp.css'
import { ThemeProvider } from './context/ThemeContext'
import { App } from './App'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </React.StrictMode>,
)

import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { AppProviders } from './app/AppProviders'
import { detectPlatform } from './app/platform'

// ショートカットの表示が後から変わらないよう、OS が分かってから描く
void detectPlatform().then((platform) => {
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <AppProviders platform={platform}>
        <App />
      </AppProviders>
    </React.StrictMode>,
  )
})

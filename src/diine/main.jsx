import React from 'react';
import ReactDOM from 'react-dom';
import { DiineApp } from './DiineApp.jsx';

document.documentElement.lang = 'en';
const mount = document.getElementById('root');
if (window.React && window.ReactDOM && ReactDOM.createRoot) {
  ReactDOM.createRoot(mount).render(<DiineApp />);
} else {
  mount.innerHTML = '<div class="boot" role="alert">DIINE could not load its interface library. Check your connection and reload the page.</div>';
}

import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/global.css';
import './styles/workspace.css';

if (navigator.platform.startsWith('Mac'))
  document.documentElement.classList.add('macos');

const element = document.getElementById('root');
if (element) createRoot(element).render(<App />);

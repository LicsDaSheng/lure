import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/global.css';

const element = document.getElementById('root');
if (element) createRoot(element).render(<App />);

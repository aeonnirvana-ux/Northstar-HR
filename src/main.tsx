import {createRoot} from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { GlassToaster } from './components/liquid-glass/glass-toast';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <MotionConfig reducedMotion="user">
    <App />
    <GlassToaster maxVisible={2} gather={false} />
  </MotionConfig>
);

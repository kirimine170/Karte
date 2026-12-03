// エントリーポイント
import './ui.css';
import './accounting/accounting.css';
import { initIcons } from './components/icons';
import { App } from './app';

// アプリケーションの初期化
initIcons();
const app = new App();
app.init().catch((error) => {
    console.error('Failed to initialize application:', error);
});

// クリーンアップ（必要に応じて）
window.addEventListener('beforeunload', () => {
    app.destroy();
});

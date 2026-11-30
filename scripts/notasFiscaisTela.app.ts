/**
 * `useApp` falso do smoke:notas-fiscais-tela. O empacotador do smoke troca o
 * `import { useApp } from '../App'` de components/Notifications.tsx por este
 * arquivo (App.tsx não exporta o contexto, e montá-lo traria o app inteiro).
 *
 * O entry preenche `appState` antes de montar a tela.
 */
export const appState: Record<string, any> = {};

export const useApp = () => appState as any;

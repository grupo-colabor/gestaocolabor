/**
 * ENTRADA DO SMOKE DE LAYOUT — smoke:layout-despesa
 *
 * Monta a linha de item de despesa (ExpenseItemRow, o componente de verdade)
 * dentro de cartões com as larguras que o painel de Medição produz:
 * estreito (Outras Despesas, w-80 ≈ 256px) e médio (md:grid-cols-3 ≈ 267px:
 * Café/Almoço/Jantar e, desde 12/2026, Hospedagem/Locomoção/Combustível).
 * O largo (≈ 432px, Hospedagem/Locomoção em lg:grid-cols-2 até 12/2026) fica
 * como referência de tela larga. O runner (smokeLayoutDespesa.ts) abre este
 * bundle num Chromium headless e mede: nenhum botão pode sair do cartão nem
 * ter texto cortado — inclusive o "Mover para …" (linhas 7 e 8).
 *
 * Não roda no app; é só fixture de layout.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import ExpenseItemRow from '../components/measurement/ExpenseItemRow';
import type { Attachment } from '../types';

const item = (id: string, over: Partial<Attachment> = {}): Attachment => ({
  id,
  name: 'Lançamento Avulso',
  url: '#',
  type: 'text/plain',
  date: '2026-09-01T10:00:00',
  category: 'ALMOCO',
  value: '1234,56',
  ...over,
});

const noop = () => {};

const LARGURAS: { id: string; px: number; rotulo: string }[] = [
  { id: 'estreito', px: 256, rotulo: 'Outras Despesas (w-80)' },
  { id: 'medio', px: 267, rotulo: 'Hospedagem/Locomoção/Combustível e Café/Almoço/Jantar (md:grid-cols-3)' },
  { id: 'largo', px: 432, rotulo: 'Cartão largo (referência; lg:grid-cols-2 até 12/2026)' },
];

function App() {
  return (
    <div className="p-6 space-y-6 bg-slate-100 min-h-screen">
      {LARGURAS.map(l => (
        <div key={l.id} className="space-y-2">
          <p className="text-xs text-slate-500">{l.rotulo} — {l.px}px</p>
          <div data-card={l.id} style={{ width: l.px }} className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-2">
            {/* item com as duas flags marcadas (rótulos no estado "ativo") */}
            <ExpenseItemRow
              attachment={item(`${l.id}-1`, { reembolsavel: false, pagoPeloInstrutor: true })}
              onUpdateValue={noop}
              onRemove={noop}
              showReembolsavel
              onToggleReembolsavel={noop}
              onTogglePagoPeloInstrutor={noop}
            />
            {/* item sem flag marcada, com nome longo de arquivo */}
            <ExpenseItemRow
              attachment={item(`${l.id}-2`, { name: 'comprovante-restaurante-mina-de-brucutu-2026-08-13.pdf', url: 'https://example.invalid/x.pdf', type: 'application/pdf' })}
              onUpdateValue={noop}
              onRemove={noop}
              showReembolsavel
              onToggleReembolsavel={noop}
              onTogglePagoPeloInstrutor={noop}
              donoPadraoNome="Clayton Ribeiro"
            />
            {/* item sem dono marcado como pago: aviso na linha de baixo */}
            <ExpenseItemRow
              attachment={item(`${l.id}-3`, { pagoPeloInstrutor: true })}
              onUpdateValue={noop}
              onRemove={noop}
              showReembolsavel={false}
              onTogglePagoPeloInstrutor={noop}
              donoPadraoNome="Clayton Ribeiro"
            />
            {/* 4: notinha GRAVADA com valor 0 — selo "Notinha sem valor", sem erro */}
            <ExpenseItemRow
              attachment={item(`${l.id}-4`, { name: 'nota.pdf', url: 'https://example.invalid/n.pdf', type: 'application/pdf', value: 0 })}
              onUpdateValue={noop}
              onRemove={noop}
              showReembolsavel
              onToggleReembolsavel={noop}
              onTogglePagoPeloInstrutor={noop}
            />
            {/* 5: número GRAVADO com 3 casas (as duas flags) — "1,234", selo "Valor suspeito" e erro */}
            <ExpenseItemRow
              attachment={item(`${l.id}-5`, { value: 1.234, reembolsavel: false, pagoPeloInstrutor: true })}
              onUpdateValue={noop}
              onRemove={noop}
              showReembolsavel
              onToggleReembolsavel={noop}
              onTogglePagoPeloInstrutor={noop}
            />
            {/* 6: texto ambíguo em edição — borda vermelha e "use 1.234,00", sem selo */}
            <ExpenseItemRow
              attachment={item(`${l.id}-6`, { value: '1.234' })}
              onUpdateValue={noop}
              onRemove={noop}
              showReembolsavel
              onToggleReembolsavel={noop}
              onTogglePagoPeloInstrutor={noop}
            />
            {/* 7: Combustível com as duas flags ativas + "Mover para Locomoção" (o pior caso: três botões) */}
            <ExpenseItemRow
              attachment={item(`${l.id}-7`, { category: 'COMBUSTIVEL', name: 'cupom-posto-ipiranga-rodovia-br381-2026-08-13.jpg', url: 'https://example.invalid/c.jpg', type: 'image/jpeg', reembolsavel: false, pagoPeloInstrutor: true })}
              onUpdateValue={noop}
              onRemove={noop}
              showReembolsavel
              onToggleReembolsavel={noop}
              onTogglePagoPeloInstrutor={noop}
              onMover={noop}
              moverRotulo="Mover para Locomoção"
            />
            {/* 8: Locomoção de interna (sem "Não reembolsa") + "Mover para Combustível" */}
            <ExpenseItemRow
              attachment={item(`${l.id}-8`, { category: 'LOCOMOCAO' })}
              onUpdateValue={noop}
              onRemove={noop}
              showReembolsavel={false}
              onTogglePagoPeloInstrutor={noop}
              onMover={noop}
              moverRotulo="Mover para Combustível"
            />
          </div>
        </div>
      ))}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);

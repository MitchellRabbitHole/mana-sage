import type { Game } from '../../types';
import type { Advice, CoachReport } from '../../engine/coach';
import { Icon } from '../icons';
import { CardTile, PlayerDot } from '../components';
import { act, toast } from '../../store';
import { me, playFromHand, mulligan, keepHand, isMyTurn, findCard } from '../../engine/game';
import { openScanner } from '../Scanner';
import { draw } from '../../engine/game';

const KIND_ICON: Record<string, string> = {
  mulligan: 'hand', land: 'board', cast: 'play', attack: 'sword', hold: 'shield', block: 'shield', draw: 'deck', threat: 'eye', warn: 'skull', info: 'info', win: 'crown',
};

export function CoachTab({ g, report, openCard, onAttack, onBlocks }: { g: Game; report: CoachReport; openCard: (iid: string) => void; onAttack: () => void; onBlocks: () => void }) {
  const my = me(g);
  const maxThreat = Math.max(1, ...report.threats.map((t) => t.score));

  const doAdvice = (a: Advice) => {
    if (a.playIid) {
      const f = findCard(g, a.playIid);
      if (!f) return;
      act((d) => playFromHand(d, a.playIid!));
      toast(`${f.card.name} played`, 'ok');
    }
  };

  const mullAction = async (a: Advice) => {
    if (a.title.startsWith('Mulligan')) {
      act(mulligan);
      const lib = [...new Set(getLib(g))];
      const limits: Record<string, number> = {};
      getLib(g).concat(my.hand.map((h) => h.name)).forEach((n) => (limits[n] = (limits[n] ?? 0) + 1));
      const res = await openScanner({ title: `Mulligan to ${7 - (g.mulligans + 1)}`, subtitle: 'Shuffle, draw 7 and scan them', candidates: [...new Set([...lib, ...my.hand.map((h) => h.name)])], expected: 7, learn: true, limits });
      if (res?.length) act((d) => draw(d, res.map((r) => r.name)));
    } else {
      act((d) => keepHand(d, a.cardNames ?? []));
      toast('Hand kept — good luck!', 'ok');
    }
  };

  return (
    <div class="pad col" style={{ paddingTop: 0 }}>
      <div class="hero col gap6">
        <div class="tiny" style={{ color: 'var(--gold)', fontWeight: 800, letterSpacing: '.08em' }}>{g.phase === 'mulligan' ? 'OPENING HAND' : isMyTurn(g) ? 'YOUR TURN · BEST LINE' : 'OPPONENT TURN · STAY READY'}</div>
        <h2>{report.headline}</h2>
        <div class="row wrap gap6 small">
          <span class="chip"><Icon name="bolt" size={12} />{report.mana.total} mana open</span>
          {Object.entries(report.mana.colors).map(([c, n]) => <span key={c} class="chip"><span class={`ms ${c}`} style={{ width: 12, height: 12 }} />{n}</span>)}
          <span class="chip">✋ {my.hand.length}</span>
          <span class="chip">📚 {report.odds.library}</span>
        </div>
      </div>

      {report.advice.map((a) => (
        <div key={a.id} class={`advice k-${a.kind}`}>
          <div class="ic"><Icon name={KIND_ICON[a.kind] ?? 'info'} size={18} /></div>
          <div class="grow">
            <div style={{ fontWeight: 700 }}>{a.title}</div>
            {a.why.length > 0 && <ul class="why">{a.why.map((w, i) => <li key={i}>{w}</li>)}</ul>}
            {a.cardIids && a.cardIids.length > 0 && a.kind !== 'attack' && (
              <div class="row gap6" style={{ marginTop: 8, overflowX: 'auto' }}>
                {a.cardIids.slice(0, 4).map((iid) => { const f = findCard(g, iid); return f ? <div key={iid} style={{ width: 64, flex: 'none' }}><CardTile name={f.card.name} onClick={() => openCard(iid)} /></div> : null; })}
              </div>
            )}
            <div class="row gap6" style={{ marginTop: 8 }}>
              {a.playIid && <button class="btn xs primary" onClick={() => doAdvice(a)}><Icon name="check" size={14} />Done — record it</button>}
              {(a.kind === 'attack' || a.kind === 'win') && <button class="btn xs primary" onClick={onAttack}><Icon name="sword" size={14} />Open attack planner</button>}
              {a.kind === 'block' && <button class="btn xs primary" onClick={onBlocks}><Icon name="shield" size={14} />Plan blocks</button>}
              {a.kind === 'mulligan' && (
                <>
                  <button class="btn xs primary" onClick={() => mullAction(a)}>{a.title.startsWith('Mulligan') ? 'Mulligan & rescan' : 'Keep'}</button>
                  <button class="btn xs" onClick={() => mullAction({ ...a, title: a.title.startsWith('Mulligan') ? 'Keep' : 'Mulligan' })}>{a.title.startsWith('Mulligan') ? 'Keep anyway' : 'Mulligan anyway'}</button>
                </>
              )}
            </div>
          </div>
        </div>
      ))}
      {!report.advice.length && <div class="empty">Nothing urgent. {isMyTurn(g) ? 'Pass the turn when ready.' : 'Wait for your turn.'}</div>}

      {report.threats.length > 0 && g.phase !== 'mulligan' && (
        <>
          <div class="section-title">Threat assessment</div>
          <div class="card col">
            {report.threats.map((t, i) => {
              const p = g.players.find((x) => x.id === t.pid)!;
              return (
                <div key={t.pid} class="col gap4">
                  <div class="row between">
                    <span class="row gap6" style={{ fontWeight: 650 }}><PlayerDot color={p.color} />{i === 0 && t.score > 3 ? '👑 ' : ''}{t.name}</span>
                    <span class="tiny dim">{t.power} power · {p.life} life</span>
                  </div>
                  <div class="meter"><div style={{ width: `${(t.score / maxThreat) * 100}%`, background: i === 0 ? 'linear-gradient(90deg,#c0392b,#ef5a5a)' : undefined }} /></div>
                  {t.topThreat && <div class="tiny dim">Key card: {t.topThreat.name}</div>}
                  {t.notes.map((n) => <div key={n} class="tiny" style={{ color: 'var(--warn)' }}>• {n}</div>)}
                </div>
              );
            })}
          </div>
        </>
      )}

      <div class="section-title">Your library odds</div>
      <div class="card kv">
        <span class="muted">Next card is a land</span><b>{Math.round(report.odds.land * 100)}%</b>
        <span class="muted">Land within 2 draws</span><b>{Math.round(report.odds.nextLandIn2 * 100)}%</b>
        <span class="muted">Next card is ramp</span><b>{Math.round(report.odds.ramp * 100)}%</b>
        <span class="muted">Next card draws cards</span><b>{Math.round(report.odds.draw * 100)}%</b>
      </div>
      <div class="tiny dim" style={{ textAlign: 'center' }}>Advice is computed on your phone from the rules of the game & the cards' text — no AI, no internet needed.</div>
    </div>
  );
}

function getLib(g: Game) {
  return g.myLibrary;
}

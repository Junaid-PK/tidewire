import { h, ALT } from '../core/dom.js';
export default {
  id: 'help',
  title: 'Commands and keys',
  group: 'Tidewire',
  commands: [{ name: 'HELP', help: 'Every command and keyboard shortcut', example: 'HELP' }],
  mount(ctx) {
    const groups = Map.groupBy(ctx.panels(), (d) => d.group ?? 'Other');
    const row = (k, text, run) =>
      h(
        'tr',
        {},
        h(
          'td',
          { class: 'l' },
          run
            ? h(
                'button',
                { type: 'button', class: 'btn', onclick: () => ctx.run(run, { fresh: true }) },
                h('span', { class: 'num' }, k),
              )
            : k,
        ),
        h('td', { class: 'l soft', style: { 'white-space': 'normal' } }, text),
      );
    const keys = [
      ['/', 'Go to the command bar. Typing any letter does the same.'],
      ['Enter', 'Run in the focused panel'],
      ['Shift Enter', 'Run in a new panel'],
      [`${ALT} arrows`, 'Move between panels'],
      [`${ALT} Shift arrows`, 'Swap panels'],
      [`${ALT} 1 to 5`, 'Switch workspace'],
      [`${ALT} F`, 'Fill the workspace with this panel, or put it back'],
      [`${ALT} W`, 'Close this panel'],
      ['Esc', 'Leave the command bar'],
    ];
    const shell = [
      ['SPLIT', 'Add an empty panel to the right. SPLIT DOWN adds it below.'],
      ['MAX', 'Fill the workspace with the focused panel'],
      ['CLOSE', 'Close the focused panel'],
      ['THEME', 'Switch between day and night'],
      ['RESET', 'Put this workspace back to its original panels'],
    ];
    ctx.el.append(
      h(
        'div',
        { class: 'pad' },
        h(
          'p',
          { class: 'soft' },
          'Type a symbol to point every linked panel at it. Type a command to change the focused panel. Click a command below to open it in a new panel.',
        ),
        [...groups].map(([g, defs]) => [
          h('h3', { class: 'sec' }, g),
          h(
            'table',
            { class: 'tbl' },
            h(
              'tbody',
              {},
              defs.flatMap((d) => d.commands.map((c) => row(c.example ?? c.name, c.help, c.example ?? c.name))),
            ),
          ),
        ]),
        h('h3', { class: 'sec' }, 'Workspace'),
        h(
          'table',
          { class: 'tbl' },
          h(
            'tbody',
            {},
            shell.map(([k, t]) => row(h('span', { class: 'num' }, k), t)),
          ),
        ),
        h('h3', { class: 'sec' }, 'Keys'),
        h(
          'table',
          { class: 'tbl' },
          h(
            'tbody',
            {},
            keys.map(([k, t]) => row(h('kbd', {}, k), t)),
          ),
        ),
      ),
    );
    ctx.status({ source: 'Tidewire' });
  },
};

// Browser code never imports Node code and vice versa; nothing imports in a circle.
export default {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    { name: 'browser-stays-browser', comment: 'ui/ and spikes/ run on the phone: no Node code', severity: 'error',
      from: { path: '^(ui|spikes)/' }, to: { path: '^(tools/|server/|serve\\.ts)' } },
    { name: 'browser-no-node-builtins', comment: 'ui/ and spikes/ run on the phone: no Node built-ins', severity: 'error',
      from: { path: '^(ui|spikes)/' }, to: { dependencyTypes: ['core'] } },
    { name: 'node-uses-pure-ui-only', comment: 'tools/ and the server share only the pure ui/ modules (types, event schema, round fold), nothing that touches the DOM', severity: 'error',
      from: { path: '^(tools/|server/|serve\\.ts)' }, to: { path: '^ui/', pathNot: '^ui/(data|events|round|pill|mood|view-spec|arms|slots|remote-markup|test-media|formats|load-progress|results-data|run-diag5\\.fixture|fixtures/replay)\\.ts$' } },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    // npm packages and the sibling playsvideo checkout are leaves, not part of this graph.
    doNotFollow: { path: ['node_modules', '^\\.\\./'] },
  },
};

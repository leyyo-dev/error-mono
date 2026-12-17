import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { stackFrames } from '@leyyo/error';

describe('stack frames', () => {
  test('[error-t29] the at lines become frames, the innermost first; other lines are skipped', () => {
    const stack = [
      '    at InvoiceController.broken (file:///app/dist/invoice.js:12:9)',
      '    at async Promise.all (index 0)',
      '    at file:///app/dist/main.js:3:1',
      '    at run (/app/node_modules/@leyyo/core/dist/index.js:40:7)',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
      '    at Array.map (native)',
      'Caused by: leyyo.core.BaseError',
    ].join('\n');
    testMatch.same(stackFrames.parse(stack), [
      {
        function: 'InvoiceController.broken',
        file: 'file:///app/dist/invoice.js',
        line: 12,
        column: 9,
        isLibrary: false,
      },
      { function: 'Promise.all', isLibrary: true },
      { file: 'file:///app/dist/main.js', line: 3, column: 1, isLibrary: false },
      {
        function: 'run',
        file: '/app/node_modules/@leyyo/core/dist/index.js',
        line: 40,
        column: 7,
        isLibrary: true,
      },
      {
        function: 'process.processTicksAndRejections',
        file: 'node:internal/process/task_queues',
        line: 105,
        column: 5,
        isLibrary: true,
      },
      { function: 'Array.map', isLibrary: true },
    ]);
    testMatch.same(stackFrames.parse(undefined), []);
  });
});

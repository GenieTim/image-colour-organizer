import { spawn } from 'node:child_process';
import commonjs from '@rollup/plugin-commonjs';
import resolve from '@rollup/plugin-node-resolve';
import terser from '@rollup/plugin-terser';
import livereload from 'rollup-plugin-livereload';
import svelte from 'rollup-plugin-svelte';

const production = !process.env.ROLLUP_WATCH;

function serve() {
	let started = false;

	return {
		writeBundle() {
			if (!started) {
				started = true;

				spawn('npm', ['run', 'start', '--', '--dev'], {
					stdio: ['ignore', 'inherit', 'inherit'],
					shell: true
				});
			}
		}
	};
}

export default [
	{
		input: 'src/main.js',
		output: {
			sourcemap: true,
			format: 'iife',
			name: 'app',
			file: 'public/build/bundle.js'
		},
		plugins: [
			svelte({
				emitCss: false,
				compilerOptions: {
					dev: !production
				}
			}),
			resolve({
				browser: true,
				dedupe: ['svelte']
			}),
			commonjs(),
			!production && serve(),
			!production && livereload('public'),
			production && terser()
		],
		watch: {
			clearScreen: false
		}
	},
	{
		input: 'src/workers/indexer.worker.js',
		output: {
			sourcemap: true,
			format: 'iife',
			file: 'public/build/indexer.worker.js'
		},
		plugins: [
			resolve({
				browser: true
			}),
			commonjs(),
			production && terser()
		],
		watch: {
			clearScreen: false
		}
	}
];

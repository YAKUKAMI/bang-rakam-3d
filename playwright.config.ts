import {defineConfig,devices} from '@playwright/test';
export default defineConfig({
  testDir:'./tests',
  fullyParallel:false,
  workers:1,
  timeout:60000,
  expect:{timeout:15000},
  use:{...devices['Desktop Chrome'],channel:'msedge',viewport:{width:1440,height:900},
    baseURL:'http://127.0.0.1:4173',launchOptions:{args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']},trace:'retain-on-failure'},
  webServer:{command:'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort',url:'http://127.0.0.1:4173/',reuseExistingServer:true},
});

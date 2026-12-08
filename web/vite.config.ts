import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // เรียก REST API (server/ — Express + MySQL) ผ่าน path สัมพัทธ์ /api ตอนพัฒนา — รัน `npm run dev` ในโฟลเดอร์ server/ ด้วย
    proxy: { '/api': 'http://127.0.0.1:3001' },
  },
})

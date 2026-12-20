import {createApp} from 'vue'
import App from './App.vue'
import {router} from './router'
import {api} from './api/client'
import './styles.css'

router.beforeEach(async (to) => {
  if (to.meta.public) return true
  try {
    await api.me()
    return true
  } catch {
    return {name: 'login'}
  }
})

createApp(App).use(router).mount('#app')

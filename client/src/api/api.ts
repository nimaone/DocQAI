import axios from 'axios'

const api = axios.create({
  baseURL: '/api',
  timeout: 240000, // Increased timeout for AI responses (4 minutes)
})

// Attach JWT on every request
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('docqai_token')
  if (token) {
    config.headers = config.headers || {}
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

// Bounce to /login on 401
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && !window.location.pathname.includes('/login')) {
      localStorage.removeItem('docqai_token')
      localStorage.removeItem('docqai_user')
      window.location.href = '/login'
    }
    return Promise.reject(error)
  }
)

export const setAuthToken = (token: string | null) => {
  if (token) localStorage.setItem('docqai_token', token)
  else localStorage.removeItem('docqai_token')
}

export const getAuthUser = () => {
  try {
    const raw = localStorage.getItem('docqai_user')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export default api
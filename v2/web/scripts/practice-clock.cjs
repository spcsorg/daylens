const now = Date.now
const shift = Date.parse(process.env.PRACTICE_DATE) - now()
Date.now = () => now() + shift

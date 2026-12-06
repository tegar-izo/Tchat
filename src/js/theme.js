export function initTheme(state) {
    state.darkTheme = localStorage.getItem('theme') === 'dark';
    state.accentColor = localStorage.getItem('accent') || 'blue';
    updateTheme(state);
    updateAccent(state);
}

export function toggleTheme(state) {
    state.darkTheme = !state.darkTheme;
    localStorage.setItem('theme', state.darkTheme ? 'dark' : 'light');
    updateTheme(state);
    updateAccent(state);
}

export function changeAccent(state, color) {
    state.accentColor = color;
    localStorage.setItem('accent', color);
    updateAccent(state);
}

export function updateTheme(state) {
    if (state.darkTheme) {
        document.documentElement.classList.add('dark');
        document.body.classList.add('dark');
    } else {
        document.documentElement.classList.remove('dark');
        document.body.classList.remove('dark');
    }
}

export function updateAccent(state) {
    const root = document.documentElement;
    
    // Light Mode Expressive Themes
    const lightThemes = {
        'blue':    { pc: '#1E88E5', ph: '#42A5F5', pl: '#E3F2FD', bg: '#F0F4FA', w: '#F8FAFF', text: '#FFFFFF' },
        'green':   { pc: '#2E7D32', ph: '#43A047', pl: '#E8F5E9', bg: '#F1F8F2', w: '#F8FCF8', text: '#FFFFFF' },
        'red':     { pc: '#C62828', ph: '#E53935', pl: '#FFEBEE', bg: '#FFF5F5', w: '#FFFAFA', text: '#FFFFFF' }
    };

    // Dark Mode Deep Expressive Themes
    const darkThemes = {
        'blue':    { pc: '#90CAF9', ph: '#64B5F6', pl: '#1A237E', bg: '#0D1421', w: '#1A2332', text: '#003258' },
        'green':   { pc: '#A5D6A7', ph: '#81C784', pl: '#1B3A1F', bg: '#0D1F0E', w: '#1A2F1B', text: '#1B3320' },
        'red':     { pc: '#EF9A9A', ph: '#E57373', pl: '#3D1F1F', bg: '#1F0F0F', w: '#2F1A1A', text: '#4A0E0E' }
    };

    const theme = state.darkTheme ? darkThemes[state.accentColor] : lightThemes[state.accentColor];
    const colors = theme || (state.darkTheme ? darkThemes['blue'] : lightThemes['blue']);
    
    root.style.setProperty('--pc', colors.pc);
    root.style.setProperty('--ph', colors.ph);
    root.style.setProperty('--pl', colors.pl);
    root.style.setProperty('--bg', colors.bg);
    root.style.setProperty('--w', colors.w);
    root.style.setProperty('--sent-text', colors.text);
}

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegStatic = require('ffmpeg-static');

// Указываем путь к статичному бинарнику FFmpeg
ffmpeg.setFfmpegPath(ffmpegStatic);

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 600,
    height: 500,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false, // Для упрощения архитектуры до 1 HTML файла
      sandbox: false // КРИТИЧНО для доступа к путям файлов
    }
  });
  mainWindow.loadFile('index.html');
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Обработка запроса на конвертацию
ipcMain.handle('process-files', async (event, files) => {
  // Запрашиваем папку для сохранения
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Выберите папку для сохранения',
    properties: ['openDirectory']
  });

  if (canceled || filePaths.length === 0) return { status: 'canceled' };
  const outDir = filePaths[0];

  const results = [];

  for (const file of files) {
    // Проверка на наличие пути
    if (!file || !file.path) {
        console.error("Ошибка: Объект файла не содержит пути", file);
        continue; 
    }
    const ext = path.extname(file.path).toLowerCase();
    const baseName = path.basename(file.path, ext);
    let outPath, command;

    try {
      await new Promise((resolve, reject) => {
        command = ffmpeg(file.path);

        // Распределение по типам файлов
        if (file.type.startsWith('image/')) {
          outPath = path.join(outDir, `${baseName}.avif`);
          command
            .outputOptions([
              '-c:v libaom-av1',
              '-crf 30',
              '-b:v 0',
              '-still-picture 1'
            ])
            .save(outPath);
            
        } else if (file.type.startsWith('video/')) {
          outPath = path.join(outDir, `${baseName}.mp4`);
          command
            .videoCodec('hevc_nvenc')
            .outputOptions([
              '-preset p7',      // Максимальное качество для NVENC
              '-tune hq',        // Настройка на высокое качество
              '-rc vbr',         // Переменный битрейт
              '-cq 22',          // Визуально без потерь (для веба — идеально)
              '-multipass 2',    // Двухпроходное кодирование для точности
              '-spatial-aq 1',   // Сохранение мелких деталей (важно для 3D текстур)
              '-tag:v hvc1'      // Для корректного воспроизведения в браузерах и на iOS
            ])
            .audioCodec('aac')
            .audioBitrate('192k')
            .save(outPath);

        } else if (file.type.startsWith('audio/')) {
          outPath = path.join(outDir, `${baseName}.webm`);
          command
            .noVideo()
            .audioCodec('libopus')
            .audioBitrate('128k') // Оптимально для Opus
            .save(outPath);
        } else {
          resolve(); // Пропускаем неизвестные форматы
          return;
        }

        command.on('end', () => {
          results.push({ file: file.name, status: 'success' });
          event.sender.send('progress', `Готово: ${file.name}`);
          resolve();
        }).on('error', (err) => {
          results.push({ file: file.name, status: 'error', error: err.message });
          event.sender.send('progress', `Ошибка: ${file.name} - ${err.message}`);
          resolve(); // Продолжаем с остальными файлами даже при ошибке
        });
      });
    } catch (e) {
      console.error(e);
    }
  }

  return { status: 'done', results };
});
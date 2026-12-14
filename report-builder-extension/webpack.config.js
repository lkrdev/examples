const path = require('path')

module.exports = {
  entry: './src/index.tsx',
  output: {
    filename: 'bundle.js',
    path: path.resolve(__dirname, 'dist'),
    publicPath: 'https://localhost:8080/',
    clean: true,
  },
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
  },
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        loader: 'ts-loader',
        exclude: /node_modules/,
        options: {
          compilerOptions: { noEmit: false },
        },
      },
    ],
  },
  optimization: {
    splitChunks: false,
  },
  devServer: {
    host: 'localhost',
    allowedHosts: 'all',
    headers: { 'Access-Control-Allow-Origin': '*' },
  },
}

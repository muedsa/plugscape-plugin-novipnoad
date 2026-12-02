# 第三方组件声明

`dist/main.js` 打包了以下第三方组件。各组件的许可证文本与版权声明如下。

`node-html-parser` 发行包自带一个已打包好的 ESM 文件（`dist/index.mjs`），其依赖（css-select、entities 等）已内联在该文件中，因此下列组件都出现在最终产物里。

| 组件             | 版本  | 许可证       | 用途                                 |
| ---------------- | ----- | ------------ | ------------------------------------ |
| node-html-parser | 9.0.7 | MIT          | 解析站点 HTML、CSS 选择器查询        |
| css-select       | 5.2.2 | BSD-2-Clause | node-html-parser 的选择器实现        |
| css-what         | 6.2.2 | BSD-2-Clause | CSS 选择器解析                       |
| domhandler       | 5.0.3 | BSD-2-Clause | DOM 节点模型                         |
| domutils         | 3.2.2 | BSD-2-Clause | DOM 遍历工具                         |
| domelementtype   | 2.3.0 | BSD-2-Clause | DOM 节点类型                         |
| dom-serializer   | 2.0.0 | MIT          | DOM 序列化                           |
| entities         | 8.1.0 | BSD-2-Clause | HTML 实体解码（直接依赖）            |
| entities         | 4.5.0 | BSD-2-Clause | HTML 实体解码（dom-serializer 传递） |
| nth-check        | 2.1.1 | BSD-2-Clause | `nth-*` 选择器                       |
| boolbase         | 1.0.0 | ISC          | css-select 的基础工具                |

## 版权声明

- node-html-parser：Copyright 2019 Tao Qiufeng
- css-select、css-what、domhandler、domutils、domelementtype、entities、nth-check、boolbase：Copyright (c) Felix Böhm
- dom-serializer：Copyright (c) 2014 The cheeriojs contributors

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## BSD 2-Clause License

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## ISC License

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.

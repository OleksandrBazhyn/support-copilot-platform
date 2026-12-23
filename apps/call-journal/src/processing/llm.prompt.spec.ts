import {
  ANALYSIS_INSTRUCTIONS,
  NOTE_INSTRUCTIONS,
  analysisInput,
} from './llm.prompt.js';

describe('prompts', () => {
  // the note goes to the CRM under the name of the operator (a man, the only
  // operator for now): his own actions are masculine singular; the client's
  // gender is never named
  it('asks for the operator in the masculine singular for own actions, no client gender', () => {
    expect(NOTE_INSTRUCTIONS).toContain('Рід і число');
    expect(NOTE_INSTRUCTIONS).toContain('пояснив, показав, перевірив');
    expect(NOTE_INSTRUCTIONS).toContain('Про клієнта не вказуй статі');
    expect(NOTE_INSTRUCTIONS).toContain('«хотіла»');
    // what our side does later: «ми» or impersonal, not «повідомлю»
    expect(NOTE_INSTRUCTIONS).toContain(
      'а не «повідомлю», «надішлю», «передам колезі»',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain('Рід і число, як у call_summary');
  });

  // ANALYSIS_INSTRUCTIONS is built from NOTE_INSTRUCTIONS by replacing one
  // phrase: if the intro of the note prompt changes, a replace that matches
  // nothing would go unnoticed
  it('builds the analysis prompt from the note prompt with its intro changed', () => {
    expect(NOTE_INSTRUCTIONS).toContain('заповни три поля');
    expect(ANALYSIS_INSTRUCTIONS).toContain('заповни поля нотатки й звернення');
    expect(ANALYSIS_INSTRUCTIONS).not.toContain('заповни три поля');
  });

  it('keeps every rule of the note prompt in the analysis prompt', () => {
    const rest = NOTE_INSTRUCTIONS.replace(
      'заповни три поля',
      'заповни поля нотатки й звернення',
    );
    expect(ANALYSIS_INSTRUCTIONS.startsWith(rest)).toBe(true);
  });

  it('treats a thanks-only call as without content, unless it confirms an open candidate (D-45, D-60)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain('Розмова лише з подяки');
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Якщо клієнт підтверджує, що вирішено проблему відкритого кандидата (статус не DONE), зміст є',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'подяка, що стосується закритого кандидата (статус DONE), або без кандидата — без змісту',
    );
    expect(ANALYSIS_INSTRUCTIONS).not.toContain('у списку його немає');
    // writeNote has no candidates: the rule would reject closing thanks there
    expect(NOTE_INSTRUCTIONS).not.toContain('Розмова лише з подяки');
  });

  it('counts any new question or follow-up on a closed candidate as content (D-60)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'будь-яке нове питання, скарга чи продовження справи щодо закритого кандидата («дякую, працює, але ще одне щодо цього») — зміст і дзвінок цього кандидата',
    );
  });

  it('treats an offer of goods or services to us, spam and cold calls as without content (D-60)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'пропозиція нам товарів чи послуг, спам, обзвін',
    );
    expect(NOTE_INSTRUCTIONS).toContain(
      'пропозиція нам товарів чи послуг, спам, обзвін',
    );
  });

  // D-79: a call only to find out whether we called has no matter in it
  it('treats a call only to find out whether we called as without content', () => {
    for (const prompt of [ANALYSIS_INSTRUCTIONS, NOTE_INSTRUCTIONS]) {
      expect(prompt).toContain(
        'дзвінок лише щоб з’ясувати, чи ми телефонували',
      );
      // the list of D-60 stays as it was
      expect(prompt).toContain(
        'пропозиція нам товарів чи послуг, спам, обзвін',
      );
    }
  });

  it('matches a call to a candidate by the same matter, a closed one too (D-60)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Кандидати можуть бути закриті (статус DONE)',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'клієнт дзвонить по тому самому питанню',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain('навіть якщо кандидат закритий');
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Нове питання, інша справа чи справа, запланована на потім — null',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain('При сумніві став null');
  });

  it('closes a ticket when our side owes the client nothing (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'DONE (Завершено): ні ми, ні інший виконавець (розробник, вендор, відділ) нічого не винні клієнтові після розмови',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Це стан за замовчуванням: став DONE, якщо немає чіткої причини для іншого статусу',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'далі дію виконує сам клієнт (оплатити, приїхати, надіслати, спробувати, передзвонити «колись» чи за потреби)',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Явне підтвердження клієнта словами не потрібне',
    );
    expect(ANALYSIS_INSTRUCTIONS).not.toContain(
      'Без підтвердження клієнта не став DONE',
    );
  });

  it('does not keep a ticket open for an action of the client (D-59, D-60)', () => {
    expect(ANALYSIS_INSTRUCTIONS).not.toContain(
      'клієнт має надіслати чи спробувати щось і повідомити',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Дії клієнта звернення відкритим не тримають і нової справи не створюють',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'клієнт сам піде перевіряти без нашої обіцянки — це його дія, DONE',
    );
  });

  it('closes a ticket when we promise to send an invoice, a letter or a document (D-60)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Обіцянка надіслати рахунок, лист чи документ — це DONE',
    );
    expect(ANALYSIS_INSTRUCTIONS).not.toContain(
      'обіцяли перевірити, передзвонити, надіслати рахунок',
    );
    expect(ANALYSIS_INSTRUCTIONS).not.toContain(
      'ми винні — IN_PROGRESS. У DONE лишаються',
    );
  });

  it('gives TASK_ASSIGNED priority when another person does the action (D-58)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Якщо дію виконає інша особа (розробник, вендор, інший відділ), це TASK_ASSIGNED, а не IN_PROGRESS.',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'TASK_ASSIGNED (Поставлено задачу): потрібна відповідь розробника, вендора чи іншого відділу',
    );
  });

  it('keeps side matters out of the request type (D-58)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Додаткові справи в тій самій розмові впливають на products і ticket_summary, але не на тип.',
    );
  });

  it('keeps IN_PROGRESS for our own unfinished action on the same matter, not an invoice or a letter (D-60)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      "IN_PROGRESS (В роботі): лише коли розмова явно лишила нашу власну незавершену дію щодо цього ж питання, яка не є рахунком чи листом (наприклад, ми обіцяли самі з'ясувати й повідомити результат)",
    );
  });

  it('chooses the request type by the main reason of the call (D-58)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Тип визначає головна причина дзвінка',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain('«Консультація»');
    expect(ANALYSIS_INSTRUCTIONS).toContain('«Видача/продовження КЕП»');
  });

  it('says a visit, an invoice or a payment do not define the type, the matter does (D-59, D-60)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Запис на візит, рахунок чи оплата самі тип не визначають: тип дає суть справи',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'видати КЕП — «Видача/продовження КЕП»',
    );
    expect(ANALYSIS_INSTRUCTIONS).not.toContain(
      'для справ без продукту чи технічного питання',
    );
  });

  it('sends a problem handed to another performer to TASK_ASSIGNED, not DONE (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Якщо проблему передано іншому виконавцю — це TASK_ASSIGNED, не DONE',
    );
  });

  it('limits «Організаційне» to a matter of booking, address, schedule or documents of our centre (D-60)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      '«Організаційне» — питання запису, адреси, графіка чи документів у нашому центрі',
    );
  });

  it('leaves the type «Ліцензія/оплата» to a matter that is about a licence or its payment (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      '«Ліцензія/оплата» — коли суть справи саме ліцензія чи її оплата',
    );
  });

  describe('company (D-62)', () => {
    it('explains company_index: one company, several, unclear, candidate', () => {
      expect(ANALYSIS_INSTRUCTIONS).toContain('company_index: номер компанії');
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'Якщо у списку одна компанія, обери її, якщо розмова явно не про іншу.',
      );
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'за назвою чи кодом ЄДРПОУ, які прозвучали, або за контекстом розмови',
      );
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'хибна компанія гірша за порожню',
      );
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'обери ту саму компанію, що вказана в кандидата',
      );
      expect(NOTE_INSTRUCTIONS).not.toContain('company_index');
    });

    const base = {
      transcript: 'Тестова розмова',
      candidates: [],
      products: [],
      requestTypes: [],
    };

    it('lists the companies numbered from 1, with a code or "немає"', () => {
      const text = analysisInput({
        ...base,
        companies: [
          { title: 'Тест ТОВ', edrpou: '12345678' },
          { title: 'Тест ФОП', edrpou: null },
        ],
      });
      expect(text).toContain(
        'Компанії клієнта:\n1. Тест ТОВ, ЄДРПОУ: 12345678\n2. Тест ФОП, ЄДРПОУ: немає',
      );
    });

    it('has no company block without companies', () => {
      expect(analysisInput({ ...base, companies: [] })).not.toContain(
        'Компанії клієнта',
      );
    });

    it('shows the company of a candidate only when it has one', () => {
      const candidate = {
        id: 1,
        summary: 'Тестова суть',
        status: 'DONE' as const,
        products: [],
        requestType: null,
        calls: [],
      };
      const text = analysisInput({
        ...base,
        companies: [],
        candidates: [
          { ...candidate, companyTitle: 'Тест ТОВ' },
          { ...candidate, id: 2, companyTitle: null },
        ],
      });
      expect(text.match(/компанія: /g)).toHaveLength(1);
      expect(text).toContain('компанія: Тест ТОВ');
    });

    describe('calls of a candidate (D-63)', () => {
      const candidate = {
        id: 1,
        summary: 'Тестова суть',
        status: 'IN_PROGRESS' as const,
        products: [],
        requestType: null,
        companyTitle: null,
      };

      it('lists the summaries oldest first, with the Kyiv time', () => {
        const text = analysisInput({
          ...base,
          companies: [],
          candidates: [
            {
              ...candidate,
              calls: [
                // summer: UTC+3
                {
                  startedAt: new Date('2026-07-01T09:05:00Z'),
                  summary: 'Перший',
                },
                // winter: UTC+2, the next day in Kyiv
                {
                  startedAt: new Date('2026-12-20T22:30:00Z'),
                  summary: 'Другий',
                },
              ],
            },
          ],
        });
        expect(text).toContain(
          '  суть: Тестова суть\n  підсумки дзвінків (від найстаршого):\n    - 01.07.2026 12:05: Перший\n    - 21.12.2026 00:30: Другий\n  статус: IN_PROGRESS',
        );
      });

      it('has no block without calls', () => {
        const text = analysisInput({
          ...base,
          companies: [],
          candidates: [{ ...candidate, calls: [] }],
        });
        expect(text).not.toContain('підсумки дзвінків');
      });
    });

    it('asks for a short ticket summary from all the calls, and an empty one for a new ticket (D-63)', () => {
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'нотатка в картку підприємства в CRM',
      );
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'Нове звернення (ticket_id = null): поверни порожній рядок',
      );
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'склади одну цілісну історію з підсумків усіх його дзвінків і цього дзвінка, у хронологічному порядку',
      );
      expect(ANALYSIS_INSTRUCTIONS).toContain('2-4 речення, до 600 символів');
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'чого не сказано, не додавай, причин не вигадуй',
      );
      // D-72: the short-note limits of D-66 are gone
      expect(NOTE_INSTRUCTIONS).toContain('80-250 символів');
      expect(NOTE_INSTRUCTIONS).toContain('до 500 символів');
      // what to leave out first, so the note stays short
      expect(NOTE_INSTRUCTIONS).toContain('Не пиши другорядного');
      expect(NOTE_INSTRUCTIONS).not.toContain('до 200 символів');
      expect(NOTE_INSTRUCTIONS).not.toContain('Не пиши обіцянок і планів');
    });

    it('keeps KEP issue work and the visit wording out of the technical class and notes', () => {
      expect(NOTE_INSTRUCTIONS).toContain(
        'Усе, що входить у саму видачу чи продовження КЕП, — не технічне, навіть коли робили разом по AnyDesk',
      );
      expect(NOTE_INSTRUCTIONS).toContain('«записано на перевидачу КЕП»');
      expect(NOTE_INSTRUCTIONS).toContain('Дату й час запису не пиши');
      expect(NOTE_INSTRUCTIONS).toContain(
        '«порекомендував записатися на перевидачу КЕП»',
      );
      expect(NOTE_INSTRUCTIONS).toContain(
        'Перелік документів, які взяти на візит',
      );
      expect(NOTE_INSTRUCTIONS).toContain('Не пиши порожніх фраз без змісту');
      expect(NOTE_INSTRUCTIONS).toContain('Рахунок, який обіцяли надіслати');
    });

    it('keeps form numbers and short error names, as the live notes do', () => {
      expect(NOTE_INSTRUCTIONS).toContain(
        'версія програми, назва помилки й форми (11.02.217, GetPrimaryDoc, 1391105, 20-ОПП, ПН, РК)',
      );
      expect(NOTE_INSTRUCTIONS).toContain(
        'Приклади нотаток (так пишуть колеги',
      );
    });

    it('asks for plain words a salesperson understands, without technical details', () => {
      expect(NOTE_INSTRUCTIONS).toContain('менеджери з продажу');
      expect(NOTE_INSTRUCTIONS).toContain(
        'Довгі тексти й коди помилок, шляхи, налаштування переказуй своїми словами',
      );
      expect(NOTE_INSTRUCTIONS).not.toContain('версію, текст помилки');
    });

    describe('a note for the company card (D-72)', () => {
      it('tells the story in order: the matter, what was done, how it ended, what is open', () => {
        expect(NOTE_INSTRUCTIONS).toContain('1. З чим звернулися');
        expect(NOTE_INSTRUCTIONS).toContain('2. Що робили');
        expect(NOTE_INSTRUCTIONS).toContain(
          '3. Чим закінчилось на кінець розмови',
        );
        expect(NOTE_INSTRUCTIONS).toContain('4. Що лишилось відкритим');
        // the cause is written when it is established, and it explains the result
        expect(NOTE_INSTRUCTIONS).toContain(
          'Якщо причину встановили, напиши її простими словами',
        );
      });

      it('writes what is not done: what, why, whether it will be and who does it, only as said', () => {
        expect(NOTE_INSTRUCTIONS).toContain(
          'що саме, чому (причина, названа в розмові), чи буде вона виконана й хто це робитиме',
        );
        expect(NOTE_INSTRUCTIONS).toContain(
          'Чого в розмові не сказано (хто, коли), не вигадуй',
        );
        // a next step is not added by habit
        expect(NOTE_INSTRUCTIONS).toContain(
          'коли питання вирішено, нічого про майбутнє не пиши',
        );
        // an agreement of the call («наберуть, якщо...») is written as agreed
        expect(NOTE_INSTRUCTIONS).toContain(
          '«наберуть, якщо виникнуть питання»',
        );
      });

      it('keeps the note true to the call: no promise as a done action, no guessed cause', () => {
        expect(NOTE_INSTRUCTIONS).toContain('нотатка має відповідати розмові');
        expect(NOTE_INSTRUCTIONS).toContain('припущення — на факт');
        expect(NOTE_INSTRUCTIONS).toContain(
          'Обіцянку не видавай за виконану дію',
        );
        expect(NOTE_INSTRUCTIONS).toContain('не домислюй кінцівку');
        expect(NOTE_INSTRUCTIONS).toContain(
          'Не пиши, що щось зроблено чи надіслано, якщо оператор лише збирається',
        );
      });

      it('does not trust the roles of the transcript: who calls whom is written neutrally', () => {
        expect(NOTE_INSTRUCTIONS).toContain('ролі легко переплутати');
        expect(NOTE_INSTRUCTIONS).toContain('«домовилися про дзвінок завтра»');
      });

      it('names urgency and a state that differs between companies', () => {
        expect(NOTE_INSTRUCTIONS).toContain(
          'Терміновість і строки, названі в розмові, пиши',
        );
        expect(NOTE_INSTRUCTIONS).toContain('по якій саме що лишилось');
      });

      it('counts a thanks that confirms a result the closed candidate still lacks as content (D-72)', () => {
        expect(ANALYSIS_INSTRUCTIONS).toContain(
          'Те саме для закритого кандидата (DONE), якщо в його суті результат ще не названо',
        );
        // the old rule stays for a plain thanks
        expect(ANALYSIS_INSTRUCTIONS).toContain(
          'подяка, що стосується закритого кандидата (статус DONE), або без кандидата — без змісту',
        );
      });
    });

    it("does not treat the client's own administrator as a performer: that is the client's action, DONE (D-72)", () => {
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'Виконавець — лише з нашого боку',
      );
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'Адміністратор, ІТ-відділ чи підрядник клієнта — сторона клієнта',
      );
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'звернення DONE, а не TASK_ASSIGNED',
      );
    });

    it('keeps TASK_ASSIGNED while the candidate waits for the other side', () => {
      expect(ANALYSIS_INSTRUCTIONS).toContain(
        'Якщо кандидат уже в TASK_ASSIGNED, а в цьому дзвінку відповіді виконавця немає',
      );
    });

    it('does not count a KEP issue or extension as technical by itself', () => {
      expect(NOTE_INSTRUCTIONS).toContain(
        'Видача чи продовження КЕП саме по собі не технічне',
      );
      expect(NOTE_INSTRUCTIONS).toContain(
        'вкажи в нотатці, що саме налаштовано',
      );
    });
  });
});
